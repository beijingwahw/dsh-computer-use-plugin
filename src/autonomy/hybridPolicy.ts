// Model-driven GUI/MCP hybrid policy core. The policy only consumes a
// host-trusted choice catalog and a bounded model-client port; it never opens a
// network connection, invokes MCP tools, reads credentials, or declares task
// success. Production use remains opt-in through explicit policy injection.
import { canonicalDigest as digest } from '../contentDigest';
import { boundedInteger as boundedOption, isFiniteNumber as finiteNumber, safeCount } from '../dialects/numbers';
import { exactKeys, isPlainRecord as isRecord, validDigest } from '../dialects/recordShape';
import { canonicalJson } from '../dialects/canonical';
import type { PolicyAction, PolicyContext, PolicyDecision } from './policyEngine';
import type { PolicyPort } from './autoPilot';
import type { WorldSnapshot } from './worldSnapshot';

export type HybridPolicyChoiceKind = 'click' | 'type' | 'scroll' | 'hotkey' | 'mcp_invoke' | 'cli_invoke';
export type HybridPolicyCatalogStyle = 'neutral' | 'cost-aware' | 'verification-aware';
export type HybridPolicyFailureCode =
  | 'client-unavailable'
  | 'catalog-unavailable'
  | 'invalid-catalog'
  | 'empty-catalog'
  | 'prompt-too-large'
  | 'client-error'
  | 'client-timeout'
  | 'malformed-reply'
  | 'unknown-choice'
  | 'invalid-arguments'
  | 'unsafe-output'
  | 'low-confidence'
  | 'internal-error';

export interface HybridPolicyArgumentProperty {
  type: 'string' | 'number' | 'boolean';
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  enum?: readonly (string | number | boolean)[];
}

export interface HybridPolicyArgumentSchema {
  type: 'object';
  required: readonly string[];
  properties: Readonly<Record<string, HybridPolicyArgumentProperty>>;
  additionalProperties: false;
}

export interface HybridPolicyMcpChoice {
  serverId: string;
  toolId: string;
  digest?: string;
  allowedSurfaces?: readonly string[];
  approvalScopeDigest?: string | null;
}

export interface HybridPolicyCliChoice {
  toolId: string;
  digest?: string;
  allowedSurfaces?: readonly string[];
  approvalScopeDigest?: string | null;
}

export interface HybridPolicyChoice {
  id: string;
  kind: HybridPolicyChoiceKind;
  label: string;
  argumentSchema?: HybridPolicyArgumentSchema;
  riskTier: PolicyAction['riskTier'];
  sideEffect: boolean;
  verifiable: boolean;
  allowSensitiveArguments?: boolean;
  /** Host-only target. Never projected into the model prompt. */
  target?: PolicyAction['target'];
  /** Host-only fixed GUI payload, for example an exact hotkey chord. */
  fixedPayload?: Readonly<Record<string, unknown>>;
  mcp?: HybridPolicyMcpChoice;
  cli?: HybridPolicyCliChoice;
  cost?: number;
  reliability?: number;
  verification?: string;
}

export interface HybridPolicyCatalogPort {
  list(ctx: PolicyContext): readonly HybridPolicyChoice[] | Promise<readonly HybridPolicyChoice[]>;
}

export interface HybridPolicyClientRequest {
  model: string;
  system: string;
  prompt: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
}

export interface HybridPolicyClientReply {
  ok: boolean;
  value?: unknown;
  usage?: { promptTokens?: number; completionTokens?: number };
  latencyMs: number;
  model: string;
  providerId?: string;
  replySha256: string;
  replyBytes: number;
  error?: string;
}

export interface HybridPolicyClient {
  decide(request: HybridPolicyClientRequest): Promise<HybridPolicyClientReply>;
}

export interface ModelDrivenHybridPolicyOptions {
  client?: HybridPolicyClient;
  catalog?: HybridPolicyCatalogPort | readonly HybridPolicyChoice[];
  model?: string;
  system?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  maxPromptBytes?: number;
  minConfidence?: number;
  catalogStyle?: HybridPolicyCatalogStyle;
  promptVersion?: string;
}

export interface HybridPolicyPromptProjection {
  version: string;
  instruction: string;
  outputSchema: {
    type: 'object';
    required: readonly string[];
    additionalProperties: false;
    properties: Record<string, { type: string }>;
  };
  goal: string;
  successCriteria: string[];
  progress: Array<{ index: number; criterion: string; status: string }>;
  budgetRemaining: { steps: number; ms: number } | null;
  world: {
    width: number;
    height: number;
    dhash: string | null;
    textDigest: string;
    popups: string[];
    degraded: string[];
    elements: Array<{
      index: number;
      label: string;
      role: string;
      bbox: { x0: number; x1: number; y0: number; y1: number };
      center: { x: number; y: number };
      confidence: number;
      source: string;
      interactive: boolean | null;
    }>;
  };
  history: Array<{
    kind: string;
    outcome: string;
    targetLabel: string | null;
    payloadKeys: string[];
    toolId: string | null;
    numericArguments: Record<string, number>;
  }>;
  catalog: unknown[];
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SENSITIVE_KEY_RE = /^(?:password|passwd|token|secret|api[_-]?key|authorization|cookie|credential|private[_-]?key)$/i;
const MAX_CHOICES = 64;
const MAX_ELEMENTS = 128;
const MAX_HISTORY = 32;
const MAX_SCHEMA_PROPERTIES = 32;
const MAX_ENUM_VALUES = 32;
const MAX_LABEL_CHARS = 256;
const MAX_TEXT_CHARS = 2_000;
const MAX_ARGUMENT_STRING_CHARS = 4_096;
const MAX_REPLY_BYTES = 65_536;
const DEFAULT_SYSTEM = 'You are a conservative computer-use policy. Choose exactly one host-provided choice. Never invent coordinates, tools, risks, approvals, sessions, or lifecycle identities. Return exactly one JSON object with keys choiceId, arguments, rationale, expectedEffect, confidence. confidence must be between 0 and 1. Do not echo the input.';

function cleanText(value: unknown, maxChars: number): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= maxChars
    && value === value.trim() && !CONTROL_RE.test(value);
}

function boundedFinite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function validPropertyName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value);
}

function validArgumentProperty(value: unknown): value is HybridPolicyArgumentProperty {
  if (!isRecord(value)) return false;
  const allowed = new Set(['type', 'maxLength', 'minimum', 'maximum', 'enum']);
  if (Object.keys(value).some(key => !allowed.has(key))) return false;
  if (value.type !== 'string' && value.type !== 'number' && value.type !== 'boolean') return false;
  if (value.maxLength !== undefined && (!safeCount(value.maxLength) || value.maxLength < 1 || value.maxLength > MAX_ARGUMENT_STRING_CHARS)) return false;
  if (value.type !== 'string' && value.maxLength !== undefined) return false;
  if (value.minimum !== undefined && (!finiteNumber(value.minimum) || value.type !== 'number')) return false;
  if (value.maximum !== undefined && (!finiteNumber(value.maximum) || value.type !== 'number')) return false;
  if (value.minimum !== undefined && value.maximum !== undefined && value.minimum > value.maximum) return false;
  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || value.enum.length === 0 || value.enum.length > MAX_ENUM_VALUES) return false;
    for (const item of value.enum) {
      if (value.type === 'string' && !cleanText(item, MAX_ARGUMENT_STRING_CHARS)) return false;
      if (value.type === 'number' && !finiteNumber(item)) return false;
      if (value.type === 'boolean' && typeof item !== 'boolean') return false;
    }
  }
  return true;
}

function validArgumentSchema(value: unknown): value is HybridPolicyArgumentSchema {
  if (!isRecord(value) || !exactKeys(value, ['type', 'required', 'properties', 'additionalProperties'])
      || value.type !== 'object' || value.additionalProperties !== false
      || !Array.isArray(value.required) || value.required.length > MAX_SCHEMA_PROPERTIES
      || !value.required.every(validPropertyName) || new Set(value.required).size !== value.required.length
      || !isRecord(value.properties)) return false;
  const properties = value.properties;
  const keys = Object.keys(properties);
  if (keys.length > MAX_SCHEMA_PROPERTIES || keys.some(key => !validPropertyName(key) || !validArgumentProperty(properties[key]))) return false;
  return value.required.every(key => Object.hasOwn(properties, key));
}

function validHostPayloadValue(value: unknown, depth = 0): boolean {
  if (depth > 4) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return value.length <= MAX_ARGUMENT_STRING_CHARS && !CONTROL_RE.test(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 64 && value.every(item => validHostPayloadValue(item, depth + 1));
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length <= 32 && keys.every(key => validPropertyName(key) && !SENSITIVE_KEY_RE.test(key)
    && validHostPayloadValue(value[key], depth + 1));
}

function validFixedPayload(value: unknown): value is Readonly<Record<string, unknown>> {
  return isRecord(value) && validHostPayloadValue(value);
}

function validTarget(value: unknown): value is NonNullable<PolicyAction['target']> {
  if (!isRecord(value) || !exactKeys(value, ['bbox', 'center', 'label']) || !cleanText(value.label, 512)
      || !isRecord(value.bbox) || !isRecord(value.center)) return false;
  const bbox = value.bbox;
  const center = value.center;
  if (!exactKeys(bbox, ['x0', 'y0', 'x1', 'y1']) || !exactKeys(center, ['x', 'y'])) return false;
  return [bbox.x0, bbox.y0, bbox.x1, bbox.y1, center.x, center.y].every(finiteNumber);
}

function validSurface(value: unknown): value is string {
  return cleanText(value, 256);
}

function validMcpChoice(value: unknown): value is HybridPolicyMcpChoice {
  if (!isRecord(value)) return false;
  const allowed = new Set(['serverId', 'toolId', 'digest', 'allowedSurfaces', 'approvalScopeDigest']);
  if (Object.keys(value).some(key => !allowed.has(key))) return false;
  if (typeof value.serverId !== 'string' || !ID_RE.test(value.serverId)
      || typeof value.toolId !== 'string' || !ID_RE.test(value.toolId)) return false;
  if (value.digest !== undefined && !validDigest(value.digest)) return false;
  if (value.allowedSurfaces !== undefined && (!Array.isArray(value.allowedSurfaces)
      || value.allowedSurfaces.length === 0 || value.allowedSurfaces.length > 16
      || !value.allowedSurfaces.every(validSurface) || new Set(value.allowedSurfaces).size !== value.allowedSurfaces.length)) return false;
  if (value.approvalScopeDigest !== undefined && value.approvalScopeDigest !== null && !validDigest(value.approvalScopeDigest)) return false;
  return true;
}

function validCliChoice(value: unknown): value is HybridPolicyCliChoice {
  if (!isRecord(value)) return false;
  const allowed = new Set(['toolId', 'digest', 'allowedSurfaces', 'approvalScopeDigest']);
  if (Object.keys(value).some(key => !allowed.has(key))) return false;
  if (typeof value.toolId !== 'string' || !ID_RE.test(value.toolId)) return false;
  if (value.digest !== undefined && !validDigest(value.digest)) return false;
  if (value.allowedSurfaces !== undefined && (!Array.isArray(value.allowedSurfaces)
      || value.allowedSurfaces.length === 0 || value.allowedSurfaces.length > 16
      || !value.allowedSurfaces.every(validSurface) || new Set(value.allowedSurfaces).size !== value.allowedSurfaces.length)) return false;
  if (value.approvalScopeDigest !== undefined && value.approvalScopeDigest !== null && !validDigest(value.approvalScopeDigest)) return false;
  return true;
}

function validHotkeyPayload(value: unknown): boolean {
  if (!isRecord(value) || !Object.hasOwn(value, 'keys') || !Array.isArray(value.keys)
      || value.keys.length < 1 || value.keys.length > 8 || !value.keys.every(key => cleanText(key, 32))) return false;
  return Object.keys(value).every(key => key === 'keys' || validHostPayloadValue(value[key]));
}

export function validateHybridPolicyChoice(value: unknown): value is HybridPolicyChoice {
  if (!isRecord(value)) return false;
  const allowed = new Set([
    'id', 'kind', 'label', 'argumentSchema', 'riskTier', 'sideEffect', 'verifiable',
    'allowSensitiveArguments', 'target', 'fixedPayload', 'mcp', 'cli', 'cost', 'reliability', 'verification',
  ]);
  if (Object.keys(value).some(key => !allowed.has(key))) return false;
  if (typeof value.id !== 'string' || !ID_RE.test(value.id)
      || !['click', 'type', 'scroll', 'hotkey', 'mcp_invoke', 'cli_invoke'].includes(String(value.kind))
      || !cleanText(value.label, MAX_LABEL_CHARS)
      || !['benign', 'sensitive', 'destructive'].includes(String(value.riskTier))
      || typeof value.sideEffect !== 'boolean' || typeof value.verifiable !== 'boolean') return false;
  if (value.allowSensitiveArguments !== undefined && typeof value.allowSensitiveArguments !== 'boolean') return false;
  if (value.argumentSchema !== undefined && !validArgumentSchema(value.argumentSchema)) return false;
  if (value.target !== undefined && !validTarget(value.target)) return false;
  if (value.fixedPayload !== undefined && !validFixedPayload(value.fixedPayload)) return false;
  if (value.mcp !== undefined && !validMcpChoice(value.mcp)) return false;
  if (value.cli !== undefined && !validCliChoice(value.cli)) return false;
  if (value.cost !== undefined && (!finiteNumber(value.cost) || value.cost < 0 || value.cost > 1)) return false;
  if (value.reliability !== undefined && (!finiteNumber(value.reliability) || value.reliability < 0 || value.reliability > 1)) return false;
  if (value.verification !== undefined && !cleanText(value.verification, 512)) return false;
  const kind = value.kind as HybridPolicyChoiceKind;
  if (kind === 'click' || kind === 'type') {
    if (value.target === undefined) return false;
  } else if (value.target !== undefined) return false;
  if (kind === 'mcp_invoke') {
    if (value.mcp === undefined || value.cli !== undefined || value.fixedPayload !== undefined) return false;
  } else if (kind === 'cli_invoke') {
    if (value.cli === undefined || value.mcp !== undefined || value.fixedPayload !== undefined) return false;
  } else if (value.mcp !== undefined || value.cli !== undefined) return false;
  if (kind === 'click' && value.argumentSchema !== undefined) return false;
  if (kind === 'hotkey') {
    if (value.argumentSchema !== undefined || !validHotkeyPayload(value.fixedPayload)) return false;
  }
  if (kind === 'type') {
    const schema = value.argumentSchema as HybridPolicyArgumentSchema | undefined;
    if (schema === undefined || !schema.required.includes('text') || schema.properties.text?.type !== 'string') return false;
  }
  if (kind === 'scroll') {
    const schema = value.argumentSchema as HybridPolicyArgumentSchema | undefined;
    if (schema === undefined || !schema.required.includes('direction') || !schema.required.includes('amount')
        || schema.properties.direction?.type !== 'string' || schema.properties.amount?.type !== 'number') return false;
  }
  return true;
}

export function validateHybridPolicyCatalog(value: unknown): value is readonly HybridPolicyChoice[] {
  if (!Array.isArray(value) || value.length > MAX_CHOICES || !value.every(validateHybridPolicyChoice)) return false;
  const ids = value.map(choice => choice.id);
  return new Set(ids).size === ids.length;
}

function projectArgumentSchema(schema: HybridPolicyArgumentSchema): HybridPolicyArgumentSchema {
  return {
    type: 'object',
    required: [...schema.required],
    properties: Object.fromEntries(Object.keys(schema.properties).sort().map(key => {
      const property = schema.properties[key]!;
      return [key, {
        type: property.type,
        ...(property.maxLength === undefined ? {} : { maxLength: property.maxLength }),
        ...(property.minimum === undefined ? {} : { minimum: property.minimum }),
        ...(property.maximum === undefined ? {} : { maximum: property.maximum }),
        ...(property.enum === undefined ? {} : { enum: [...property.enum] }),
      }];
    })),
    additionalProperties: false,
  };
}

export function projectHybridPolicyCatalog(
  choices: readonly HybridPolicyChoice[],
  style: HybridPolicyCatalogStyle = 'neutral',
): unknown[] {
  if (!validateHybridPolicyCatalog(choices) || !['neutral', 'cost-aware', 'verification-aware'].includes(style)) {
    throw new Error('invalid hybrid policy catalog');
  }
  return choices.map(choice => ({
    id: choice.id,
    kind: choice.kind,
    label: choice.label,
    ...(choice.argumentSchema === undefined ? {} : { argumentSchema: projectArgumentSchema(choice.argumentSchema) }),
    riskTier: choice.riskTier,
    sideEffect: choice.sideEffect,
    verifiable: choice.verifiable,
    ...(choice.mcp === undefined ? {} : {
      mcp: {
        serverId: choice.mcp.serverId,
        toolId: choice.mcp.toolId,
        ...(choice.mcp.digest === undefined ? {} : { digest: choice.mcp.digest }),
        ...(choice.mcp.allowedSurfaces === undefined ? {} : { allowedSurfaces: [...choice.mcp.allowedSurfaces] }),
        ...(choice.mcp.approvalScopeDigest === undefined ? {} : { approvalScopeDigest: choice.mcp.approvalScopeDigest }),
      },
    }),
    ...(choice.cli === undefined ? {} : {
      cli: {
        toolId: choice.cli.toolId,
        ...(choice.cli.digest === undefined ? {} : { digest: choice.cli.digest }),
        ...(choice.cli.allowedSurfaces === undefined ? {} : { allowedSurfaces: [...choice.cli.allowedSurfaces] }),
        ...(choice.cli.approvalScopeDigest === undefined ? {} : { approvalScopeDigest: choice.cli.approvalScopeDigest }),
      },
    }),
    ...(style === 'cost-aware' && choice.cost !== undefined ? { cost: choice.cost } : {}),
    ...(style === 'cost-aware' && choice.reliability !== undefined ? { reliability: choice.reliability } : {}),
    ...(style === 'verification-aware' && choice.verification !== undefined ? { verification: choice.verification } : {}),
  }));
}

export function hybridPolicyCatalogDigest(
  choices: readonly HybridPolicyChoice[],
  style: HybridPolicyCatalogStyle = 'neutral',
): string {
  return digest(projectHybridPolicyCatalog(choices, style));
}

function snapshotProjection(snapshot: WorldSnapshot): HybridPolicyPromptProjection['world'] {
  const width = safeCount(snapshot?.width) && snapshot.width > 0 ? snapshot.width : 0;
  const height = safeCount(snapshot?.height) && snapshot.height > 0 ? snapshot.height : 0;
  const elements = (Array.isArray(snapshot?.elements) ? snapshot.elements : [])
    .filter(element => element && cleanText(element.label, 512) && cleanText(element.role, 64)
      && element.bbox && [element.bbox.x0, element.bbox.y0, element.bbox.x1, element.bbox.y1].every(finiteNumber)
      && element.center && [element.center.x, element.center.y].every(finiteNumber)
      && finiteNumber(element.confidence) && element.confidence >= 0 && element.confidence <= 1
      && ['vlm', 'local', 'fusion'].includes(String(element.source))
      && (element.interactive === null || typeof element.interactive === 'boolean'))
    .slice(0, MAX_ELEMENTS)
    .map((element, index) => ({
      index,
      label: element.label,
      role: element.role,
      bbox: { x0: element.bbox.x0, y0: element.bbox.y0, x1: element.bbox.x1, y1: element.bbox.y1 },
      center: { x: element.center.x, y: element.center.y },
      confidence: element.confidence,
      source: element.source,
      interactive: element.interactive,
    }));
  return {
    width,
    height,
    dhash: typeof snapshot?.dhash === 'string' ? snapshot.dhash : null,
    textDigest: typeof snapshot?.textDigest === 'string' ? snapshot.textDigest.slice(0, MAX_TEXT_CHARS) : '',
    popups: (Array.isArray(snapshot?.popups) ? snapshot.popups : [])
      .filter((item): item is string => cleanText(item, MAX_LABEL_CHARS)).slice(0, 16),
    degraded: (Array.isArray(snapshot?.degraded) ? snapshot.degraded : [])
      .filter((item): item is string => cleanText(item, 64)).slice(0, 16),
    elements,
  };
}

export function buildHybridPolicyPromptProjection(
  ctx: PolicyContext,
  choices: readonly HybridPolicyChoice[],
  style: HybridPolicyCatalogStyle = 'neutral',
  version = 'hybrid-v2',
): HybridPolicyPromptProjection {
  if (!validateHybridPolicyCatalog(choices)) throw new Error('invalid hybrid policy catalog');
  const spec = ctx?.spec ?? { goal: '', successCriteria: [] };
  const goal = typeof spec.goal === 'string' ? spec.goal.slice(0, MAX_TEXT_CHARS) : '';
  const successCriteria = (Array.isArray(spec.successCriteria) ? spec.successCriteria : [])
    .filter((item): item is string => cleanText(item, MAX_TEXT_CHARS)).slice(0, 64);
  const progress = (Array.isArray(ctx?.goal?.criteriaStatus) ? ctx.goal.criteriaStatus : [])
    .slice(0, 64)
    .map((item, index) => ({
      index,
      criterion: typeof item?.criterion === 'string' ? item.criterion.slice(0, MAX_TEXT_CHARS) : '',
      status: ['unverified', 'met', 'violated'].includes(String(item?.status)) ? String(item.status) : 'unverified',
    }));
  const budget = ctx?.budgetRemaining;
  const budgetRemaining = budget && finiteNumber(budget.steps) && finiteNumber(budget.ms)
    && budget.steps >= 0 && budget.ms >= 0
    ? { steps: budget.steps, ms: budget.ms }
    : null;
  const history = (Array.isArray(ctx?.history) ? ctx.history : []).slice(-MAX_HISTORY).map(item => {
    const action = item?.action;
    const payload = action?.payload;
    const numericArguments: Record<string, number> = {};
    if (isRecord(payload)) {
      for (const [key, value] of Object.entries(payload)) {
        if (validPropertyName(key) && finiteNumber(value) && Math.abs(value) <= 1_000_000_000) numericArguments[key] = value;
      }
      const nested = payload.arguments;
      if (isRecord(nested)) {
        for (const [key, value] of Object.entries(nested)) {
          if (validPropertyName(key) && finiteNumber(value) && Math.abs(value) <= 1_000_000_000) numericArguments[key] = value;
        }
      }
    }
    return {
      kind: typeof action?.kind === 'string' ? action.kind.slice(0, 64) : 'unknown',
      outcome: ['progress', 'no_effect', 'regress', 'error'].includes(String(item?.outcome)) ? String(item.outcome) : 'error',
      targetLabel: typeof action?.target?.label === 'string' ? action.target.label.slice(0, 512) : null,
      payloadKeys: isRecord(payload) ? Object.keys(payload).filter(validPropertyName).slice(0, 64) : [],
      toolId: (action?.kind === 'mcp_invoke' || action?.kind === 'cli_invoke') && typeof payload?.toolId === 'string' ? payload.toolId.slice(0, 128) : null,
      numericArguments,
    };
  });
  const instruction = 'Select exactly one id from catalog. arguments must match that choice argumentSchema, or be an empty object when no schema is present. For numeric increment/decrement choices, compute the amount from the current observed world text and the goal; never default to the minimum. Use history.numericArguments to track prior MCP arguments. confidence must be a number from 0 to 1 (for example 0.9, not 90). Return only the outputSchema object.'
    + (version === 'hybrid-v3'
      ? ' If the current world text already satisfies a prerequisite or reset/zero state, do not repeat that action; advance to the next unmet part of the goal. Never repeat an action whose expected effect is already present in the current observation. For a numeric increment/decrement choice, use one call for the entire remaining delta; do not split the delta across multiple calls. GUI click choices never accept arguments: return arguments as an empty object and never include amount, coordinates, or any other field.'
      : '');
  return {
    version,
    instruction,
    outputSchema: {
      type: 'object',
      required: ['choiceId', 'arguments', 'rationale', 'expectedEffect', 'confidence'],
      additionalProperties: false,
      properties: {
        choiceId: { type: 'string' },
        arguments: { type: 'object' },
        rationale: { type: 'string' },
        expectedEffect: { type: 'string' },
        confidence: { type: 'number' },
      },
    },
    goal,
    successCriteria,
    progress,
    budgetRemaining,
    world: snapshotProjection(ctx?.snapshot),
    history,
    catalog: projectHybridPolicyCatalog(choices, style),
  };
}

export function buildHybridPolicyPrompt(
  ctx: PolicyContext,
  choices: readonly HybridPolicyChoice[],
  style: HybridPolicyCatalogStyle = 'neutral',
  version = 'hybrid-v2',
): string {
  return canonicalJson(buildHybridPolicyPromptProjection(ctx, choices, style, version));
}

export function hybridPolicyPromptDigest(
  ctx: PolicyContext,
  choices: readonly HybridPolicyChoice[],
  style: HybridPolicyCatalogStyle = 'neutral',
  version = 'hybrid-v2',
): string {
  return digest(buildHybridPolicyPromptProjection(ctx, choices, style, version));
}

export function validateHybridPolicyArguments(choice: HybridPolicyChoice, value: unknown): value is Record<string, unknown> {
  if (!validateHybridPolicyChoice(choice) || !isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.some(key => !validPropertyName(key) || key === '__proto__' || key === 'prototype' || key === 'constructor')) return false;
  if (choice.allowSensitiveArguments !== true && keys.some(key => SENSITIVE_KEY_RE.test(key))) return false;
  const schema = choice.argumentSchema;
  if (schema === undefined) return keys.length === 0;
  if (keys.some(key => !Object.hasOwn(schema.properties, key))) return false;
  if (schema.required.some(key => !Object.hasOwn(value, key))) return false;
  for (const [key, item] of Object.entries(value)) {
    const property = schema.properties[key];
    if (property === undefined) return false;
    if (property.type === 'string') {
      if (!cleanText(item, property.maxLength ?? MAX_ARGUMENT_STRING_CHARS)) return false;
      if (property.enum !== undefined && !property.enum.includes(item)) return false;
    } else if (property.type === 'number') {
      if (!finiteNumber(item)) return false;
      if (property.minimum !== undefined && item < property.minimum) return false;
      if (property.maximum !== undefined && item > property.maximum) return false;
      if (property.enum !== undefined && !property.enum.includes(item)) return false;
    } else if (typeof item !== 'boolean') return false;
    if (property.type === 'boolean' && property.enum !== undefined && !property.enum.includes(item)) return false;
  }
  return true;
}

export type HybridPolicyOutputResult =
  | { ok: true; choice: HybridPolicyChoice; arguments: Record<string, unknown>; rationale: string; expectedEffect: string; confidence: number }
  | { ok: false; code: HybridPolicyFailureCode };

export function parseHybridPolicyOutput(
  value: unknown,
  choices: readonly HybridPolicyChoice[],
): HybridPolicyOutputResult {
  if (!validateHybridPolicyCatalog(choices)) return { ok: false, code: 'invalid-catalog' };
  if (!isRecord(value) || !exactKeys(value, ['choiceId', 'arguments', 'rationale', 'expectedEffect', 'confidence'])) {
    return { ok: false, code: 'unsafe-output' };
  }
  if (typeof value.choiceId !== 'string' || !ID_RE.test(value.choiceId)) return { ok: false, code: 'unknown-choice' };
  const choice = choices.find(item => item.id === value.choiceId);
  if (choice === undefined) return { ok: false, code: 'unknown-choice' };
  if (!validateHybridPolicyArguments(choice, value.arguments)) return { ok: false, code: 'invalid-arguments' };
  if (!cleanText(value.rationale, 1_000) || !cleanText(value.expectedEffect, 1_000)
      || !finiteNumber(value.confidence) || value.confidence < 0 || value.confidence > 1) {
    return { ok: false, code: 'unsafe-output' };
  }
  return {
    ok: true,
    choice,
    arguments: value.arguments,
    rationale: value.rationale,
    expectedEffect: value.expectedEffect,
    confidence: value.confidence,
  };
}

function actionFromOutput(parsed: Extract<HybridPolicyOutputResult, { ok: true }>): PolicyAction {
  const { choice, arguments: args, rationale, expectedEffect, confidence } = parsed;
  const base = { rationale, expectedEffect, utility: confidence, riskTier: choice.riskTier };
  if (choice.kind === 'click') {
    return { ...base, kind: 'click', target: choice.target, ...(choice.fixedPayload === undefined ? {} : { payload: { ...choice.fixedPayload } }) };
  }
  if (choice.kind === 'type') {
    return { ...base, kind: 'type', target: choice.target, payload: { ...(choice.fixedPayload ?? {}), text: args.text } };
  }
  if (choice.kind === 'scroll') {
    return { ...base, kind: 'scroll', payload: { ...(choice.fixedPayload ?? {}), direction: args.direction, amount: args.amount } };
  }
  if (choice.kind === 'hotkey') {
    return { ...base, kind: 'hotkey', payload: { ...choice.fixedPayload } };
  }
  if (choice.kind === 'mcp_invoke') {
    return {
      ...base,
      kind: 'mcp_invoke',
      payload: { serverId: choice.mcp!.serverId, toolId: choice.mcp!.toolId, arguments: args },
    };
  }
  return {
    ...base,
    kind: 'cli_invoke',
    payload: { toolId: choice.cli!.toolId, arguments: args },
  };
}

function validClientReply(value: unknown): value is HybridPolicyClientReply {
  if (!isRecord(value)) return false;
  const allowed = new Set(['ok', 'value', 'usage', 'latencyMs', 'model', 'providerId', 'replySha256', 'replyBytes', 'error']);
  const required = ['ok', 'latencyMs', 'model', 'replySha256', 'replyBytes'];
  if (Object.keys(value).some(key => !allowed.has(key)) || required.some(key => !Object.hasOwn(value, key))) return false;
  if (typeof value.ok !== 'boolean' || !finiteNumber(value.latencyMs) || value.latencyMs < 0
      || !cleanText(value.model, 128) || !validDigest(value.replySha256) || !safeCount(value.replyBytes)
      || value.replyBytes > MAX_REPLY_BYTES) return false;
  if (value.ok && !Object.hasOwn(value, 'value')) return false;
  if (value.providerId !== undefined && !cleanText(value.providerId, 128)) return false;
  if (value.error !== undefined && !cleanText(value.error, 256)) return false;
  if (value.usage !== undefined) {
    if (!isRecord(value.usage) || Object.keys(value.usage).some(key => key !== 'promptTokens' && key !== 'completionTokens')) return false;
    if (value.usage.promptTokens !== undefined && !safeCount(value.usage.promptTokens)) return false;
    if (value.usage.completionTokens !== undefined && !safeCount(value.usage.completionTokens)) return false;
  }
  return true;
}

function fallbackDecision(code: HybridPolicyFailureCode, catalogDigest: string | null = null, replyDigest: string | null = null): PolicyDecision {
  const note = [
    'model-hybrid-policy',
    code,
    ...(catalogDigest === null ? [] : [catalogDigest]),
    ...(replyDigest === null ? [] : [replyDigest]),
  ].join(':');
  return {
    action: {
      kind: 'escalate',
      payload: { reason: 'model-hybrid-policy', reasonCode: code },
      rationale: `模型 hybrid policy 失败闭合：${code}`,
      expectedEffect: '停止派发并升级人工或上游重新规划',
      utility: 0.1,
      riskTier: 'benign',
    },
    uncertain: false,
    degraded: true,
    note,
  };
}

export class ModelDrivenHybridPolicy implements PolicyPort {
  private readonly client?: HybridPolicyClient;
  private readonly catalog?: HybridPolicyCatalogPort | readonly HybridPolicyChoice[];
  private readonly model: string;
  private readonly system: string;
  private readonly temperature: number;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly maxPromptBytes: number;
  private readonly minConfidence: number;
  private readonly catalogStyle: HybridPolicyCatalogStyle;
  private readonly promptVersion: string;

  constructor(options: ModelDrivenHybridPolicyOptions = {}) {
    this.client = options.client;
    this.catalog = options.catalog;
    this.model = cleanText(options.model, 128) ? options.model : 'glm-5.3-flash';
    this.system = cleanText(options.system, 4_000) ? options.system : DEFAULT_SYSTEM;
    this.temperature = boundedFinite(options.temperature, 0, 0, 2);
    this.maxTokens = boundedOption(options.maxTokens, 1_024, 1, 8_192);
    this.timeoutMs = boundedOption(options.timeoutMs, 30_000, 1, 60_000);
    this.maxPromptBytes = boundedOption(options.maxPromptBytes, 262_144, 1_024, 1_048_576);
    this.minConfidence = boundedFinite(options.minConfidence, 0.5, 0, 1);
    this.catalogStyle = options.catalogStyle === 'cost-aware' || options.catalogStyle === 'verification-aware'
      ? options.catalogStyle
      : 'neutral';
    this.promptVersion = cleanText(options.promptVersion, 64) ? options.promptVersion : 'hybrid-v2';
  }

  private async resolveCatalog(ctx: PolicyContext): Promise<readonly HybridPolicyChoice[]> {
    if (this.catalog === undefined) throw new Error('catalog unavailable');
    if (Array.isArray(this.catalog)) return this.catalog;
    return await (this.catalog as HybridPolicyCatalogPort).list(ctx);
  }

  private async callClient(request: HybridPolicyClientRequest): Promise<HybridPolicyClientReply | null> {
    const client = this.client;
    if (client === undefined) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(() => client.decide(request)),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), request.timeoutMs); }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async decide(ctx: PolicyContext): Promise<PolicyDecision> {
    if (this.client === undefined) return fallbackDecision('client-unavailable');
    let choices: readonly HybridPolicyChoice[];
    try {
      choices = await this.resolveCatalog(ctx);
    } catch {
      return fallbackDecision('catalog-unavailable');
    }
    if (!validateHybridPolicyCatalog(choices)) return fallbackDecision('invalid-catalog');
    if (choices.length === 0) return fallbackDecision('empty-catalog');
    let catalogDigest: string;
    let prompt: string;
    try {
      catalogDigest = hybridPolicyCatalogDigest(choices, this.catalogStyle);
      prompt = buildHybridPolicyPrompt(ctx, choices, this.catalogStyle, this.promptVersion);
    } catch {
      return fallbackDecision('internal-error');
    }
    if (Buffer.byteLength(prompt, 'utf8') > this.maxPromptBytes) return fallbackDecision('prompt-too-large', catalogDigest);
    let reply: HybridPolicyClientReply | null;
    try {
      reply = await this.callClient({
        model: this.model,
        system: this.system,
        prompt,
        temperature: this.temperature,
        maxTokens: this.maxTokens,
        timeoutMs: this.timeoutMs,
      });
    } catch {
      return fallbackDecision('client-error', catalogDigest);
    }
    if (reply === null) return fallbackDecision('client-timeout', catalogDigest);
    if (!validClientReply(reply)) return fallbackDecision('malformed-reply', catalogDigest);
    if (!reply.ok) return fallbackDecision('client-error', catalogDigest, reply.replySha256);
    try {
      const parsed = parseHybridPolicyOutput(reply.value, choices);
      if (!parsed.ok) return fallbackDecision(parsed.code, catalogDigest, reply.replySha256);
      if (parsed.confidence < this.minConfidence) return fallbackDecision('low-confidence', catalogDigest, reply.replySha256);
      return {
        action: actionFromOutput(parsed),
        uncertain: parsed.confidence < 0.7,
        degraded: false,
        note: [
          'model-hybrid-policy',
          this.promptVersion,
          catalogDigest,
          parsed.choice.id,
          reply.replySha256,
        ].join(':'),
      };
    } catch {
      return fallbackDecision('internal-error', catalogDigest, reply.replySha256);
    }
  }
}
