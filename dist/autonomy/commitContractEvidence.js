// Frontier transactional-commit Evidence Graph projection: bounded, idempotent,
// secret-safe, and observational only. It never changes execution or completion.
import { canonicalDigest as fingerprint } from '../contentDigest.js';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical.js';
import { verifyCommitContractSnapshot, } from './commitContracts.js';
function clip(value, max = 256) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function digestSummary(summary) {
    return createHash('sha256').update(canonicalJson(summary), 'utf8').digest('hex');
}
export class CommitContractEvidenceProjector {
    graph;
    now;
    sessionId = '';
    surface = null;
    cursors = new Map();
    edgeKeys = new Set();
    boundaryNodes = 0;
    readbackNodes = 0;
    edges = 0;
    constructor(graph, options = {}) {
        this.graph = graph;
        this.now = typeof options.now === 'function' ? options.now : Date.now;
    }
    reset() {
        this.sessionId = '';
        this.surface = null;
        this.cursors.clear();
        this.edgeKeys.clear();
        this.boundaryNodes = 0;
        this.readbackNodes = 0;
        this.edges = 0;
    }
    project(snapshot, context = {}) {
        try {
            if (snapshot === null || !verifyCommitContractSnapshot(snapshot))
                return;
            const sessionId = clip(context.sessionId, 128) || '_anon';
            const surface = typeof context.surface === 'string' && context.surface.trim() !== ''
                ? context.surface.trim().slice(0, 256)
                : null;
            if (sessionId !== this.sessionId || surface !== this.surface)
                this.reset();
            this.sessionId = sessionId;
            this.surface = surface;
            const at = finite(context.at, this.now());
            const contracts = new Map(snapshot.contracts.map(row => [row.id, row]));
            const receipts = new Map(snapshot.receipts.map(row => [row.digest, row]));
            const intents = new Map();
            const boundaries = new Map();
            const readbacks = new Map();
            for (const contract of [...snapshot.contracts].sort((a, b) => a.digest.localeCompare(b.digest))) {
                const startedAt = snapshot.commits
                    .filter(row => row.contractId === contract.id)
                    .reduce((minimum, row) => Math.min(minimum, row.startedAt), at);
                const value = {
                    contractDigest: contract.digest,
                    actionDigest: contract.actionDigest,
                    expiresAt: contract.expiresAt,
                    uses: contract.uses,
                    maxUses: contract.maxUses,
                    status: contract.status,
                };
                const nodeId = this.upsert({
                    key: `contract:${contract.digest}`,
                    subject: `commit-contract:${contract.digest}:intent`,
                    claim: `commit-intent:${contract.status}`,
                    value,
                    at: startedAt,
                    source: 'system',
                    sourceRef: 'commit-contract-ledger',
                });
                if (nodeId !== null)
                    intents.set(contract.digest, nodeId);
            }
            for (const commit of [...snapshot.commits].sort((a, b) => a.commitId.localeCompare(b.commitId))) {
                const contract = contracts.get(commit.contractId);
                const contractDigest = contract?.digest ?? (commit.receiptDigest === null ? null : receipts.get(commit.receiptDigest)?.contractDigest ?? null);
                if (contractDigest === null)
                    continue;
                const value = {
                    commitId: commit.commitId,
                    contractDigest,
                    physicalDispatches: commit.physicalDispatches,
                    boundaryCrossed: commit.boundaryCrossed,
                    status: commit.status,
                };
                const nodeId = this.upsert({
                    key: `boundary:${commit.commitId}`,
                    subject: `commit-contract:${contractDigest}:boundary:${commit.commitId}`,
                    claim: `commit-boundary:${commit.status}`,
                    value,
                    at: commit.settledAt ?? commit.startedAt,
                    source: 'system',
                    sourceRef: 'commit-contract-ledger',
                });
                if (nodeId !== null)
                    boundaries.set(commit.commitId, { nodeId, contractDigest });
            }
            for (const receipt of [...snapshot.receipts].sort((a, b) => a.digest.localeCompare(b.digest))) {
                const value = {
                    receiptDigest: receipt.digest,
                    contractDigest: receipt.contractDigest,
                    actionDigest: receipt.actionDigest,
                    status: receipt.status,
                    reasonCode: receipt.reasonCode,
                    physicalDispatches: receipt.physicalDispatches,
                    boundaryCrossed: receipt.boundaryCrossed,
                    preconditionRevision: receipt.preconditionRevision,
                    readbackRevisions: receipt.readbackRevisions,
                    evidenceRefs: receipt.evidenceRefs,
                    startedAt: receipt.startedAt,
                    settledAt: receipt.settledAt,
                };
                const nodeId = this.upsert({
                    key: `readback:${receipt.digest}`,
                    subject: `commit-contract:${receipt.contractDigest}:readback:${receipt.digest}`,
                    claim: `commit-readback:${receipt.status}:${receipt.reasonCode}`,
                    value,
                    at: receipt.settledAt,
                    source: 'verifier',
                    sourceRef: receipt.digest,
                });
                if (nodeId !== null)
                    readbacks.set(receipt.digest, { nodeId, contractDigest: receipt.contractDigest, receipt });
            }
            for (const [commitId, boundary] of boundaries) {
                const intentId = intents.get(boundary.contractDigest);
                if (intentId !== undefined)
                    this.addEdge(intentId, boundary.nodeId, 'follows', at, 'commit intent precedes boundary');
                const commit = snapshot.commits.find(row => row.commitId === commitId);
                const readback = commit?.receiptDigest === null || commit?.receiptDigest === undefined
                    ? undefined
                    : readbacks.get(commit.receiptDigest);
                if (readback !== undefined)
                    this.addEdge(boundary.nodeId, readback.nodeId, 'causes', at, 'commit boundary precedes read-back');
            }
            for (const readback of readbacks.values()) {
                for (const evidenceRef of readback.receipt.evidenceRefs) {
                    const evidence = this.graph.getNode(evidenceRef);
                    if (evidence !== null && evidence.sessionId === this.sessionId && evidence.surface === this.surface) {
                        this.addEdge(readback.nodeId, evidence.id, 'supports', at, 'commit read-back evidence reference');
                    }
                }
            }
        }
        catch {
            // Projection is an observational sidecar; malformed snapshots and graph
            // failures never change autonomy behavior or completion.
        }
    }
    summary() {
        const base = {
            version: 1,
            secretSafe: true,
            projectedContracts: [...this.cursors.keys()].filter(key => key.startsWith('contract:')).length,
            boundaryNodes: this.boundaryNodes,
            readbackNodes: this.readbackNodes,
            edges: this.edges,
        };
        return { ...base, digest: digestSummary(base) };
    }
    upsert(input) {
        const nextFingerprint = fingerprint(input.value);
        const previous = this.cursors.get(input.key);
        if (previous !== undefined && previous.fingerprint === nextFingerprint && this.graph.getNode(previous.nodeId) !== null) {
            return previous.nodeId;
        }
        const node = this.graph.addNode({
            kind: input.key.startsWith('contract:') ? 'action' : input.key.startsWith('boundary:') ? 'action' : 'outcome',
            subject: input.subject,
            claim: input.claim,
            value: input.value,
            confidence: null,
            source: input.source,
            sourceRef: input.sourceRef,
            sessionId: this.sessionId,
            surface: this.surface,
            scope: `${input.key}:${nextFingerprint}`,
            at: input.at,
        });
        if (node === null)
            return null;
        if (previous !== undefined && this.graph.getNode(previous.nodeId) !== null) {
            this.graph.supersede(previous.nodeId, node.id, 'commit evidence updated');
        }
        this.cursors.set(input.key, { fingerprint: nextFingerprint, nodeId: node.id });
        if (input.key.startsWith('boundary:'))
            this.boundaryNodes++;
        else if (input.key.startsWith('readback:'))
            this.readbackNodes++;
        return node.id;
    }
    addEdge(from, to, relation, at, reason) {
        const key = `${from}\u0000${to}\u0000${relation}`;
        if (this.edgeKeys.has(key))
            return;
        try {
            if (this.graph.addEdge({ from, to, relation, at, reason }) !== null) {
                this.edgeKeys.add(key);
                this.edges++;
            }
        }
        catch {
            // Edge failures do not change projected nodes or autonomy behavior.
        }
    }
}
