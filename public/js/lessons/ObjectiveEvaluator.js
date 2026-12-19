export const OBJECTIVE_KINDS = ['allowed_san', 'promotion'];

/**
 * Pure, testable evaluation of a *legal* move against a lesson objective.
 * This is pedagogy, not chess analysis: a legal move that misses the lesson
 * goal is 'legal_other' — never a blunder, never engine-judged.
 */
export function evaluateObjective(objective, legalMove) {
  if (!legalMove) return { outcome: 'illegal' };
  if (!objective || !OBJECTIVE_KINDS.includes(objective.kind)) {
    throw new Error(`Unsupported lesson objective: ${objective?.kind}`);
  }
  if (objective.kind === 'allowed_san') {
    const moves = Array.isArray(objective.moves) ? objective.moves : [];
    return {
      outcome: moves.includes(legalMove.san) ? 'success' : 'legal_other'
    };
  }
  // promotion: reaching the target square by promoting, piece choice used only
  // by the controller for commit — any of q/r/b/n satisfies the objective.
  return {
    outcome: legalMove.to === objective.target && Boolean(legalMove.promotion)
      ? 'success' : 'legal_other'
  };
}
