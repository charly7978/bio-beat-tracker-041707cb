export default async function run(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const accept = page.getByRole('button', { name: /ACEPTAR Y CONTINUAR/i });
  if (await accept.count()) await accept.evaluate((button) => button.click());
  await page.waitForTimeout(300);
  const start = page.getByRole('button', { name: 'Iniciar medición', exact: true });
  if (await start.count()) await start.evaluate((button) => button.click());
  await page.waitForTimeout(1000);
  return {
    canvas: await page.locator('.monitor-canvas').evaluate((canvas) => ({ width: canvas.width, height: canvas.height, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight })),
    fullText: await page.locator('body').innerText(),
  };
}
