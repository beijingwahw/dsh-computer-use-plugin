import type { GroundedElement } from '../../src/vlm/grounding';

export function observedButton(word: Pick<GroundedElement, 'label' | 'bbox'>): GroundedElement {
  const {label,bbox} = word;
  return { id:'fixture-button',label,bbox,role:'button' as const,source:'vlm' as const,
    confidence:0.99,center:{x:(bbox.x0+bbox.x1)/2,y:(bbox.y0+bbox.y1)/2} };
}
