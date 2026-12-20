// Shared Evidence Graph validation and secret-safe reference projection for
// deterministic autonomy sidecars. Observation/planning only.
import { safeCount } from '../dialects/numbers.js';
import { isRecord } from '../dialects/recordShape.js';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical.js';
import { EvidenceGraph, } from '../evidenceGraph.js';
export function validateEvidenceGraphSnapshot(value) {
    if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.edges) ||
        value.nodes.length > 16384 || value.edges.length > 32768 || !isRecord(value.stats))
        return false;
    const stats = value.stats;
    if (!safeCount(stats.nodes) || !safeCount(stats.edges) || !safeCount(stats.evictedNodes) ||
        !safeCount(stats.evictedEdges) || stats.nodes !== value.nodes.length || stats.edges !== value.edges.length ||
        !isRecord(stats.byKind) || !isRecord(stats.byStatus) || !isRecord(stats.byRelation))
        return false;
    for (const bucket of [stats.byKind, stats.byStatus, stats.byRelation]) {
        if (Object.values(bucket).some(count => !safeCount(count)))
            return false;
    }
    const graph = new EvidenceGraph({
        now: () => 0,
        maxNodes: Math.max(1, value.nodes.length),
        maxEdges: Math.max(1, value.edges.length),
    });
    return graph.importSnapshot({ nodes: value.nodes, edges: value.edges }).ok;
}
export function projectEvidenceRef(node, relation, asOf) {
    return {
        nodeId: node.id,
        nodeDigest: createHash('sha256').update(canonicalJson(node), 'utf8').digest('hex'),
        kind: node.kind,
        status: node.status,
        relation,
        at: node.at,
        expiredAsOf: node.expiresAt !== null && node.expiresAt <= asOf,
    };
}
