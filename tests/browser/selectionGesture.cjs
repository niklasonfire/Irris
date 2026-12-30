async function center(locator) {
  await locator.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await locator.boundingBox();
  return { x: x + width / 2, y: y + height / 2 };
}

async function longPress(page, locator, drag) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  try {
    await touch('touchStart', await center(locator));
    await page.waitForTimeout(500);
    if (drag) await drag((point) => touch('touchMove', point));
    await touch('touchEnd');
  } finally {
    await cdp.detach();
  }
}

module.exports = { center, longPress };
