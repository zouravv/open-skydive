// Real Windows check: the bar stays on screen, is missing from screen capture
// and never swallows a click meant for the app behind it.
const { app, BrowserWindow, desktopCapturer, screen } = require("electron");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const { Visibility } = require("../app/visibility");
const { alignWindowsPointer } = require("../app/input-guard");

app
  .whenReady()
  .then(async () => {
    const driver = require("../app/native");
    const page = (body) => "data:text/html," + encodeURIComponent(body);
    const open = async (options, body) => {
      const win = new BrowserWindow({ frame: false, show: false, ...options });
      await win.loadURL(page(body));
      win.showInactive();
      return win;
    };
    const target = await open(
      { x: 100, y: 100, width: 500, height: 400 },
      "<body style='margin:0;background:rgb(0,0,255)' onmousedown='window.hits=(window.hits||0)+1'>",
    );
    target.setAlwaysOnTop(true);
    const bar = await open(
      { x: 150, y: 150, width: 300, height: 100, transparent: true },
      "<body style='margin:0;background:rgb(255,0,0)' onmousedown='window.hits=(window.hits||0)+1'>",
    );
    bar.setAlwaysOnTop(true, "screen-saver");
    const visibility = new Visibility(bar, true);
    const scale = screen.getPrimaryDisplay().scaleFactor;
    const point = { x: 250, y: 200 };
    async function pixel() {
      const { width, height } = screen.getPrimaryDisplay().size;
      const [source] = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: width * scale, height: height * scale },
      });
      const image = source.thumbnail;
      const size = image.getSize();
      const x = Math.round((point.x * size.width) / width);
      const y = Math.round((point.y * size.height) / height);
      const [b, g, r] = image.toBitmap().subarray((y * size.width + x) * 4);
      return { r, g, b };
    }
    const click = async () => {
      const at = screen.getCursorScreenPoint();
      alignWindowsPointer(point, at, screen, driver.move, "relaxed");
      driver.click(point, "left", 1);
      await wait(250);
    };
    const hits = (win) => win.webContents.executeJavaScript("window.hits||0");
    await wait(800);
    let seen = await pixel();
    console.log("Idle capture", seen);
    assert(seen.r > 200 && seen.b < 60, "The bar is visible when idle");
    visibility.park();
    await wait(150);
    seen = await pixel();
    console.log("Working capture", seen);
    assert(seen.b > 200 && seen.r < 60, "The bar is left out while working");
    assert(bar.isVisible());
    assert(visibility.park(point));
    await wait(35);
    await click();
    assert.equal(await hits(target), 1, "The click reached the app behind");
    assert.equal(await hits(bar), 0);
    assert(bar.isVisible());
    visibility.restore();
    await wait(150);
    await click();
    assert.equal(await hits(bar), 1, "The bar can be clicked again");
    seen = await pixel();
    assert(seen.r > 200 && seen.b < 60);
    console.log("Overlay stays visible, unseen and click-through");
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
setTimeout(() => app.exit(2), 40000).unref();
