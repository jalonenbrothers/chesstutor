/** Shared helpers for the Playwright suite: real DOM input, no shortcut moves. */
import { expect } from '@playwright/test';

/** The click target is the square rect under the (pointer-inert) pieces layer. */
export const square = name => `#board rect.square[data-square="${name}"]`;
export const state = page => page.evaluate(() => window.chessTutor.getState());
export const rendered = page => page.evaluate(() => window.chessTutor.getRendered());

/** Wait until the board's input state machine is idle again (a click-move's
 * own completion animation swallows clicks that land too early). */
export async function settleBoard(page) {
  await page.waitForFunction(() => window.chessTutor.isBoardInputIdle?.() === true);
  await page.waitForFunction(() =>
    document.querySelectorAll('#board g.markers use.marker-circle').length === 0);
}

/** Click-to-move through the cm-chessboard pointer state machine. */
export async function clickMove(page, from, to) {
  await page.click(square(from));
  await page.click(square(to));
  await settleBoard(page);
}

/** Drag-to-move via raw pointer coordinates. */
export async function dragMove(page, from, to) {
  const fromSquare = page.locator(square(from));
  const toSquare = page.locator(square(to));
  // Small viewports (mobile emulation) may show the board only partly:
  // both squares must be in the viewport before reading their coordinates.
  await fromSquare.scrollIntoViewIfNeeded();
  await toSquare.scrollIntoViewIfNeeded();
  const center = async loc => {
    const box = await loc.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const fromPoint = await center(fromSquare);
  const toPoint = await center(toSquare);
  await page.mouse.move(fromPoint.x, fromPoint.y);
  await page.mouse.down();
  await page.mouse.move((fromPoint.x + toPoint.x) / 2, (fromPoint.y + toPoint.y) / 2, { steps: 3 });
  await page.mouse.move(toPoint.x, toPoint.y, { steps: 3 });
  await page.mouse.up();
}

/**
 * Type a move into the visible typed-move field. Typed input uses the same
 * lesson policy as pointer input.
 */
export async function typeMove(page, text) {
  await page.fill('#typed-move', text);
  await page.click('#typed-move-form button[type="submit"]');
}

const SAN_FIXTURE = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O'];

/** Known 7-ply opening used across fixtures (includes castling). */
export async function playOpening(page) {
  for (const san of SAN_FIXTURE) {
    const result = await page.evaluate(s => window.chessTutor.move(s), san);
    if (!result.ok) throw new Error(`fixture move ${san} rejected: ${result.error}`);
  }
}

/** Assert the rendered board placement equals the committed session placement. */
export async function expectBoardSync(page) {
  const [live, shown] = await Promise.all([state(page), rendered(page)]);
  if (shown !== live.fen.split(' ')[0]) {
    throw new Error(`board/state divergence: rendered=${shown} live=${live.fen}`);
  }
  return true;
}

export async function switchMode(page, mode) {
  await page.selectOption('#mode', mode);
}

/** The developer FEN/PGN tools live inside a closed <details> panel. */
export async function openDeveloperTools(page) {
  await page.locator('details.advanced').click();
  await expect(page.locator('#pgn-input')).toBeVisible();
}

/** Logical marker assertions by marker class; no SVG coordinate checks. */
export async function markerSquares(page, markerClass) {
  return page.evaluate(cls =>
    [...document.querySelectorAll(`#board g.markers use.${cls}`)]
      .map(node => node.parentNode.getAttribute('data-square')), markerClass);
}

export async function expectMarkers(page, markerClass, expected) {
  const actual = await page.evaluate(cls =>
    [...document.querySelectorAll(`#board g.markers use.${cls}`)]
      .map(node => node.parentNode.getAttribute('data-square')), markerClass);
  actual.sort();
  const want = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(want)) {
    throw new Error(`markers ${markerClass}: data-square=${JSON.stringify(actual)} want ${JSON.stringify(want)}`);
  }
  return true;
}

/** Logical arrow assertions: squares pairs of drawn arrows by class. */
export async function expectArrows(page, arrowClass, expectedPairs) {
  const actual = await page.evaluate(cls =>
    [...document.querySelectorAll(`#board g.arrows g.arrow.${cls}`)]
      .map(node => node.getAttribute('data-arrow')), arrowClass).then(list => list.sort());
  const want = [...expectedPairs].map(([from, to]) => `${from}${to}`).sort();
  if (JSON.stringify(actual) !== JSON.stringify(want)) {
    throw new Error(`arrows ${arrowClass}: data-arrow=${JSON.stringify(actual)} want ${JSON.stringify(want)}`);
  }
  return true;
}
