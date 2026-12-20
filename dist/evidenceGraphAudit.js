// Evidence Graph timeline and causal audit: read-only, bounded, secret-safe.
// Snapshot status is not historical status; this module never invents transitions.
import { canonicalDigest as digest } from './contentDigest.js';
import { positiveLimit as boundedInt } from './dialects/numbers.js';
import { compareText as compareCodePoints } from './dialects/textOrder.js';
import { EvidenceGraph, } from './evidenceGraph.js';
const DEFAULT_MAX_NODES = 256;
const DEFAULT_MAX_EDGES = 512;
const DEFAULT_MAX_EVENTS = 512;
const DEFAULT_MAX_CHAINS = 16;
const DEFAULT_MAX_CHAIN_DEPTH = 8;
const MAX_NODES = 1024;
const MAX_EDGES = 2048;
const MAX_EVENTS = 2048;
const MAX_CHAINS = 64;
const MAX_CHAIN_DEPTH = 32;
const MAX_DIAGNOSTICS = 256;
const CAUSAL_BACK = new Set(['derived-from', 'used', 'causes']);
const CAUSAL_FORWARD = new Set(['causes', 'follows']);
const ROOT_KINDS = new Set(['action', 'outcome', 'prediction-outcome', 'final-state']);
function textDigest(value) {
    return digest(value);
}
function nullableDigest(value) {
    return value === null ? null : textDigest(value);
}
function projectNode(node, asOf) {
    return {
        id: node.id,
        kind: node.kind,
        source: node.source,
        at: node.at,
        expiresAt: node.expiresAt,
        status: node.status,
        expiredAsOf: node.expiresAt !== null && node.expiresAt <= asOf,
        confidence: node.confidence,
        subjectDigest: textDigest(node.subject),
        claimLength: node.claim.length,
        valueKeyCount: Object.keys(node.value).length,
        sessionDigest: textDigest(node.sessionId),
        surfaceDigest: nullableDigest(node.surface),
        frameDigest: nullableDigest(node.frameId),
        scopeDigest: nullableDigest(node.scope),
        sourceRefDigest: textDigest(node.sourceRef),
    };
}
function projectEdge(edge) {
    return {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        relation: edge.relation,
        at: edge.at,
        confidence: edge.confidence,
        resolved: edge.resolved,
        reasonLength: edge.reason.length,
        reasonDigest: textDigest(edge.reason),
    };
}
function increment(counts, key) {
    counts[key] = (counts[key] ?? 0) + 1;
}
function diagnostic(code, severity, refs) {
    return { code, severity, refs: [...new Set(refs)].sort(compareCodePoints) };
}
function compareDiagnostics(a, b) {
    return compareCodePoints(a.code, b.code) ||
        compareCodePoints(a.severity, b.severity) ||
        compareCodePoints(a.refs.join('\u0000'), b.refs.join('\u0000'));
}
function eventOrder(event) {
    return event.type === 'node-observed' ? 0 : event.type === 'edge-recorded' ? 1 : 2;
}
function compareEvents(a, b) {
    return a.at - b.at || eventOrder(a) - eventOrder(b) || compareCodePoints(a.ref, b.ref);
}
function buildTimeline(nodes, edges, asOf) {
    const events = [];
    for (const node of nodes) {
        events.push({ at: node.at, type: 'node-observed', ref: node.id, kind: node.kind });
        if (node.expiresAt !== null && node.expiresAt <= asOf) {
            events.push({ at: node.expiresAt, type: 'node-expired', ref: node.id, kind: node.kind });
        }
    }
    for (const edge of edges) {
        events.push({ at: edge.at, type: 'edge-recorded', ref: edge.id, relation: edge.relation });
    }
    return events.sort(compareEvents);
}
function buildChains(roots, nodeById, edges, maxChains, maxDepth, asOf, diagnostics) {
    const chains = [];
    const sortedEdges = [...edges].sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
    for (const root of [...roots].sort((a, b) => compareCodePoints(a.id, b.id))) {
        for (const direction of ['back', 'forward']) {
            if (chains.length >= maxChains)
                return chains;
            const seen = new Set([root.id]);
            const parents = new Map([[root.id, null]]);
            const queue = [root.id];
            const chainNodes = [root];
            const chainEdges = [];
            let cursor = 0;
            while (cursor < queue.length && chainNodes.length < maxDepth) {
                const current = queue[cursor++];
                for (const edge of sortedEdges) {
                    let next = null;
                    if (direction === 'back') {
                        if ((edge.relation === 'derived-from' || edge.relation === 'causes') && edge.to === current)
                            next = edge.from;
                        else if (edge.relation === 'used' && edge.from === current)
                            next = edge.to;
                    }
                    else if (edge.from === current && CAUSAL_FORWARD.has(edge.relation)) {
                        next = edge.to;
                    }
                    if (next === null || !nodeById.has(next))
                        continue;
                    if (seen.has(next)) {
                        let ancestor = current;
                        let cycle = false;
                        while (ancestor !== null) {
                            if (ancestor === next) {
                                cycle = true;
                                break;
                            }
                            ancestor = parents.get(ancestor) ?? null;
                        }
                        if (cycle)
                            diagnostics.push(diagnostic('causal-cycle', 'warning', [current, next, edge.id]));
                        continue;
                    }
                    seen.add(next);
                    parents.set(next, current);
                    chainNodes.push(nodeById.get(next));
                    chainEdges.push(edge);
                    queue.push(next);
                    if (chainNodes.length >= maxDepth)
                        break;
                }
            }
            chains.push({
                rootId: root.id,
                direction,
                nodes: chainNodes.map(node => projectNode(node, asOf)),
                edges: chainEdges.map(projectEdge),
            });
        }
    }
    return chains;
}
/** Audit a complete graph snapshot without mutating it or exposing raw evidence text. */
export function auditEvidenceGraphSnapshot(snapshot, options = {}) {
    try {
        const graph = new EvidenceGraph();
        const imported = graph.importSnapshot(snapshot);
        if (!imported.ok)
            return null;
        const data = graph.snapshot();
        const maxNodes = boundedInt(options.maxNodes, DEFAULT_MAX_NODES, MAX_NODES);
        const maxEdges = boundedInt(options.maxEdges, DEFAULT_MAX_EDGES, MAX_EDGES);
        const maxEvents = boundedInt(options.maxEvents, DEFAULT_MAX_EVENTS, MAX_EVENTS);
        const maxChains = boundedInt(options.maxChains, DEFAULT_MAX_CHAINS, MAX_CHAINS);
        const maxDepth = boundedInt(options.maxChainDepth, DEFAULT_MAX_CHAIN_DEPTH, MAX_CHAIN_DEPTH);
        const maxTimestamp = data.nodes.reduce((max, node) => Math.max(max, node.at), 0);
        const edgeTimestamp = data.edges.reduce((max, edge) => Math.max(max, edge.at), 0);
        const asOf = typeof options.asOf === 'number' && Number.isFinite(options.asOf)
            ? options.asOf
            : Math.max(maxTimestamp, edgeTimestamp);
        const visibleNodes = data.nodes.filter(node => node.at <= asOf).sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
        const allNodeById = new Map(data.nodes.map(node => [node.id, node]));
        const visibleNodeById = new Map(visibleNodes.map(node => [node.id, node]));
        const visibleEdges = data.edges.filter(edge => edge.at <= asOf && visibleNodeById.has(edge.from) && visibleNodeById.has(edge.to))
            .sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
        const futureNodesOmitted = data.nodes.length - visibleNodes.length;
        const futureEdgesOmitted = data.edges.length - visibleEdges.length;
        const diagnostics = [];
        for (const node of visibleNodes) {
            if (node.expiresAt !== null && node.expiresAt <= asOf && (node.status === 'active' || node.status === 'conflicted')) {
                diagnostics.push(diagnostic('expired-active', 'warning', [node.id]));
            }
        }
        for (const edge of visibleEdges) {
            const from = visibleNodeById.get(edge.from);
            const to = visibleNodeById.get(edge.to);
            if (edge.relation === 'contradicts' && !edge.resolved)
                diagnostics.push(diagnostic('unresolved-conflict', 'warning', [edge.id, from.id, to.id]));
            if (CAUSAL_BACK.has(edge.relation) || CAUSAL_FORWARD.has(edge.relation)) {
                if (from.sessionId !== to.sessionId)
                    diagnostics.push(diagnostic('cross-session-causal', 'warning', [edge.id, from.id, to.id]));
                if (from.surface !== to.surface)
                    diagnostics.push(diagnostic('cross-surface-causal', 'warning', [edge.id, from.id, to.id]));
            }
        }
        for (const edge of data.edges) {
            if (edge.at > asOf)
                continue;
            const from = allNodeById.get(edge.from);
            const to = allNodeById.get(edge.to);
            if ((from !== undefined && from.at > edge.at) || (to !== undefined && to.at > edge.at)) {
                diagnostics.push(diagnostic('edge-before-endpoint', 'critical', [edge.id, edge.from, edge.to]));
            }
        }
        if (futureNodesOmitted > 0 || futureEdgesOmitted > 0) {
            diagnostics.push(diagnostic('future-evidence-omitted', 'info', []));
        }
        const roots = visibleNodes.filter(node => ROOT_KINDS.has(node.kind));
        const chains = buildChains(roots, visibleNodeById, visibleEdges, maxChains, maxDepth, asOf, diagnostics);
        const timeline = buildTimeline(visibleNodes, visibleEdges, asOf);
        const nodes = visibleNodes.map(node => projectNode(node, asOf));
        const edges = visibleEdges.map(projectEdge);
        const byKind = {};
        const byStatus = {};
        const byRelation = {};
        for (const node of visibleNodes) {
            increment(byKind, node.kind);
            increment(byStatus, node.status);
        }
        for (const edge of visibleEdges)
            increment(byRelation, edge.relation);
        const truncated = nodes.length > maxNodes || edges.length > maxEdges || timeline.length > maxEvents ||
            roots.length * 2 > maxChains || diagnostics.length > MAX_DIAGNOSTICS;
        if (truncated)
            diagnostics.push(diagnostic('audit-truncated', 'info', []));
        diagnostics.sort(compareDiagnostics);
        const audit = {
            version: 1,
            asOf,
            statusScope: 'snapshot-status-not-historical',
            secretSafe: true,
            counts: {
                nodes: nodes.length,
                edges: edges.length,
                events: timeline.length,
                chains: chains.length,
                diagnostics: diagnostics.length,
                futureNodesOmitted,
                futureEdgesOmitted,
            },
            byKind,
            byStatus,
            byRelation,
            nodes: nodes.slice(0, maxNodes),
            edges: edges.slice(0, maxEdges),
            timeline: timeline.slice(0, maxEvents),
            chains,
            diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
        };
        return { ...audit, digest: digest(audit) };
    }
    catch {
        return null;
    }
}
/** Small anchor-safe projection; raw node/edge rows stay available only through the full audit API. */
export function summarizeEvidenceGraphAudit(audit) {
    return {
        version: 1,
        asOf: audit.asOf,
        statusScope: audit.statusScope,
        secretSafe: true,
        counts: { ...audit.counts },
        byKind: { ...audit.byKind },
        byStatus: { ...audit.byStatus },
        byRelation: { ...audit.byRelation },
        diagnostics: audit.diagnostics.map(item => ({ ...item, refs: [...item.refs] })),
        recentEvents: audit.timeline.slice(-32).map(event => ({ ...event })),
        chains: audit.chains.slice(0, 8).map(chain => ({
            rootId: chain.rootId,
            direction: chain.direction,
            nodes: chain.nodes.map(node => ({ ...node })),
            edges: chain.edges.map(edge => ({ ...edge })),
        })),
        digest: audit.digest,
    };
}
