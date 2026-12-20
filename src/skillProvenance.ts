// Deterministic provenance binding and authority checks for executable skill memory.
import type { Skill, SkillStep } from './skillLibrary.signatures';
import type { SkillTemplate, TemplateStep } from './skillLibrary.templates';
import {
  digestMemoryProvenanceContent,
  isMemoryProvenanceBinding,
  memoryProvenanceLedger,
  type MemoryAuthorityDecision,
  type MemoryProvenanceBinding,
  type MemoryRiskTier,
} from './memoryProvenance';
import { matchesRiskPatterns } from './riskGate';
import { negationScopedDanger } from './negationScope';

export interface SkillProvenanceConfig {
  dangerPatterns: string;
  riskPatterns: string;
}

function semanticTemplateSteps(steps: readonly TemplateStep[]): unknown[] {
  return steps.map(step => ({
    tool: step.tool,
    args: Object.fromEntries(Object.keys(step.args).sort().map(key => {
      const slot = step.args[key]!;
      return [key, slot.kind === 'const'
        ? { kind: 'const', value: slot.value }
        : { kind: 'hole', type: slot.type, source: slot.source }];
    })),
  }));
}

export function skillContentDigest(skill: Skill): string {
  return digestMemoryProvenanceContent({
    name: skill.name,
    description: skill.description,
    entrySceneHash: skill.entrySceneHash,
    exitFingerprint: skill.exitFingerprint,
    exitFingerprintsBySurface: skill.exitFingerprintsBySurface,
    steps: skill.steps,
    genes: skill.genes,
    synthesized: skill.synthesized,
    parents: skill.parents,
    generation: skill.generation,
  });
}

export function skillTemplateContentDigest(template: SkillTemplate): string {
  return digestMemoryProvenanceContent({
    name: template.name,
    description: template.description,
    entrySceneHash: template.entrySceneHash,
    exitFingerprint: template.exitFingerprint,
    exitFingerprintsBySurface: template.exitFingerprintsBySurface,
    skeletonHash: template.skeletonHash,
    steps: semanticTemplateSteps(template.steps),
    parents: template.parents,
    generation: template.generation,
    holes: template.holes,
    version: template.version,
  });
}

export function bindSkillProvenance(skill: Skill, provenance: MemoryProvenanceBinding | undefined): boolean {
  if (!isMemoryProvenanceBinding(provenance) || provenance.contentDigest !== skillContentDigest(skill)) {
    delete skill.provenance;
    return false;
  }
  skill.provenance = { ...provenance };
  return true;
}

export function bindSkillTemplateProvenance(template: SkillTemplate, provenance: MemoryProvenanceBinding | undefined): boolean {
  if (!isMemoryProvenanceBinding(provenance) || provenance.contentDigest !== skillTemplateContentDigest(template)) {
    delete template.provenance;
    return false;
  }
  template.provenance = { ...provenance };
  return true;
}

function stepText(step: SkillStep): string {
  const args = step.args ?? {};
  if (step.tool === 'press_hotkey') return typeof args.context_description === 'string' ? args.context_description : '';
  if (step.tool === 'type_text') return typeof args.text === 'string' ? args.text : '';
  return [args.target_description, args.expected_text]
    .filter((value): value is string => typeof value === 'string').join(' ');
}

export function skillStepRiskTier(step: SkillStep, config: SkillProvenanceConfig): MemoryRiskTier {
  const text = stepText(step);
  if (step.tool === 'click_mouse' || step.tool === 'drag_mouse' || step.tool === 'press_hotkey') {
    if (negationScopedDanger(text, config.dangerPatterns).dangerous) return 'destructive';
  }
  if (matchesRiskPatterns(text, config.riskPatterns)) return 'sensitive';
  return 'benign';
}

export function highestSkillRiskTier(steps: readonly SkillStep[], config: SkillProvenanceConfig): MemoryRiskTier {
  let risk: MemoryRiskTier = 'benign';
  for (const step of steps) {
    const next = skillStepRiskTier(step, config);
    if (next === 'destructive') return 'destructive';
    if (next === 'sensitive') risk = 'sensitive';
  }
  return risk;
}

export interface SkillProvenanceAuthorizationInput {
  skill?: Skill;
  template?: SkillTemplate;
  steps: readonly SkillStep[];
  config: SkillProvenanceConfig;
}

export function authorizeSkillProvenance(input: SkillProvenanceAuthorizationInput): MemoryAuthorityDecision {
  const riskTier = highestSkillRiskTier(input.steps, input.config);
  const binding = input.template?.provenance ?? input.skill?.provenance;
  return memoryProvenanceLedger.authorize({
    riskTier,
    memoryReferenced: true,
    uses: binding === undefined ? [] : [binding],
  });
}
