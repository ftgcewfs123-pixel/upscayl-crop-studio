const { app, BrowserWindow } = require("electron");
const { spawn } = require("child_process");
const path = require("path");

const node = process.env.NODE_BINARY || "/usr/bin/node";

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  await win.loadURL(
    "data:text/html," +
      encodeURIComponent(
        `<div id="p"></div><script>
          const { ipcRenderer } = require("electron");
          ipcRenderer.on("crop:progress", (_event, data) => {
            document.getElementById("p").textContent = JSON.stringify(data);
          });
        </script>`,
      ),
  );
  const child = spawn(node, [path.join(__dirname, "fixtures", "fake-progress.js")]);
  let latest = null;
  child.stderr.on("data", (buf) => {
    const text = buf.toString();
    const parts = text.split(/\r\n|\n|\r/).filter((part) => part.trim());
    const source = parts.length ? parts[parts.length - 1] : text;
    const match = source.match(/(\d+(?:\.\d+)?)\s*%/);
    const resizing = /resiz/i.test(source);
    latest = resizing
      ? { message: "正在保存图片", stage: "save", percent: null }
      : match
        ? { message: "正在高清放大", stage: "upscale", percent: Number(match[1]) }
        : { message: "正在加载模型", stage: "load", percent: null };
    win.webContents.send("crop:progress", latest);
  });
  await new Promise((resolve) => child.on("close", resolve));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const text = await win.webContents.executeJavaScript(
    "document.getElementById('p').textContent",
  );
  const data = JSON.parse(text || "null");
  if (!data || (data.stage !== "save" && data.percent !== 90 && data.message !== "正在保存图片")) {
    console.error("IPC progress failed", text);
    app.exit(1);
    return;
  }
  console.log("IPC_OK", text);
  app.exit(0);
});
