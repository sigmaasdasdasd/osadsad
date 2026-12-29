import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { ESLint } from "eslint";
import globals from "globals";
import { parse } from "parse5";
import { chromium } from "playwright";

const ROOT = process.cwd();
const htmlPath = path.join(ROOT, "episode-01", "animation.html");
const html = fs.readFileSync(htmlPath, "utf8");
const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter((match) => !/\bsrc\s*=/.test(match[1]))
  .map((match) => match[2]);
if (inlineScripts.length !== 1) {
  throw new Error(\`Ожидался один встроенный JS-блок, найдено: \${inlineScripts.length}\`);
}
const js = inlineScripts[0];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// 1) HTML parse and DOM references.
const parseErrors = [];
parse(html, { onParseError: (error) => parseErrors.push(error) });
check(parseErrors.length === 0, \`HTML parser обнаружил ошибки: \${JSON.stringify(parseErrors.slice(0, 5))}\`);

const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);
check(duplicateIds.length === 0, \`Повторяющиеся DOM id: \${[...new Set(duplicateIds)].join(", ")}\`);

const idSet = new Set(ids);
const usedIds = [...js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1]);
const missingIds = [...new Set(usedIds.filter((id) => !idSet.has(id)))];
check(missingIds.length === 0, \`В JS есть ссылки на отсутствующие DOM id: \${missingIds.join(", ")}\`);

// 2) ESLint: catch undeclared variables, unreachable paths, duplicate names and unsafe syntax.
const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [{
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: globals.browser,
    },
    rules: {
      "no-undef": "error",
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-dupe-args": "error",
      "valid-typeof": "error",
      "no-sparse-arrays": "error",
      "no-unexpected-multiline": "error",
    },
  }],
});
const lintResults = await eslint.lintText(js, { filePath: "animation-inline.js" });
const lintErrors = lintResults.flatMap((result) =>
  result.messages.filter((message) => message.severity === 2)
);
if (lintErrors.length) {
  const details = lintErrors.map((error) =>
    \`animation-inline.js:\${error.line}:\${error.column} \${error.ruleId}: \${error.message}\`
  ).join("\\n");
  throw new Error(\`ESLint обнаружил ошибки:\\n\${details}\`);
}

// 3) Dialogue file references and time overlap checks.
const filesStart = js.indexOf("const files={");
const filesEnd = js.indexOf("\\n};", filesStart);
check(filesStart >= 0 && filesEnd > filesStart, "Не найдена таблица аудиофайлов.");
const fileBlock = js.slice(filesStart, filesEnd);
const audioFiles = [...fileBlock.matchAll(/([A-Za-z0-9_]+):'([^']+\.mp3)'/g)];
const audioMap = new Map(audioFiles.map((match) => [match[1], match[2]]));
const missingAudio = [];
for (const [key, file] of audioMap) {
  if (!fs.existsSync(path.join(ROOT, file))) missingAudio.push(\`\${key}: \${file}\`);
}
check(missingAudio.length === 0, \`В таблице audio есть MP3, которых нет в репозитории:\\n\${missingAudio.join("\\n")}\`);

const cueMatches = [...js.matchAll(/\{at:([0-9.]+),duration:([0-9.]+),role:'([^']+)'[^}]*\}/g)];
const cues = cueMatches.map((match) => ({ at: Number(match[1]), duration: Number(match[2]), role: match[3] })).sort((a, b) => a.at - b.at);
const overlaps = [];
for (let index = 1; index < cues.length; index += 1) {
  if (cues[index].at < cues[index - 1].at + cues[index - 1].duration - 0.02) {
    overlaps.push([cues[index - 1], cues[index]]);
  }
}
check(overlaps.length === 0, \`Пересекаются интервалы реплик: \${JSON.stringify(overlaps)}\`);

const durationMatch = js.match(/const duration=(\d+(?:\.\d+)?)/);
check(durationMatch && Number(durationMatch[1]) >= 90, "Длительность серии неожиданно уменьшилась.");
const shotsBlock = js.slice(js.indexOf("const shots="), js.indexOf("function getShot"));
const shots = [...shotsBlock.matchAll(/\{a:([0-9.]+),b:([0-9.]+)/g)]
  .map((match) => ({ a: Number(match[1]), b: Number(match[2]) }));
check(shots.length >= 10, \`Слишком мало планов камеры: \${shots.length}\`);
for (let index = 1; index < shots.length; index += 1) {
  check(Math.abs(shots[index].a - shots[index - 1].b) < 0.02,
    \`Разрыв или наложение планов камеры: \${JSON.stringify([shots[index - 1], shots[index]])}\`);
}

// 4) Real browser/WebGL runtime smoke test across the whole timeline.
const mime = (filename) => {
  const ext = path.extname(filename).toLowerCase();
  return ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".mp3": "audio/mpeg", ".json": "application/json" })[ext] || "application/octet-stream";
};
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
  const target = path.resolve(ROOT, "." + pathname);
  if (!target.startsWith(ROOT + path.sep) && target !== ROOT) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  fs.stat(target, (statError, stats) => {
    if (statError || !stats.isFile()) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": mime(target), "Cache-Control": "no-store" });
    fs.createReadStream(target).pipe(response);
  });
});
await new Promise((resolve) => server.listen(8765, "127.0.0.1", resolve));

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--enable-webgl",
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--ignore-gpu-blocklist",
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.stack || error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/net::ERR_ABORTED/.test(message.text())) {
      runtimeErrors.push("console.error: " + message.text());
    }
  });
  await page.route(/\.mp3(?:\?|$)/i, (route) => route.abort());
  await page.goto("http://127.0.0.1:8765/episode-01/animation.html?qa=1", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.THREE && window.__animationQA, { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector("canvas"), { timeout: 10000 });
  const canvasInfo = await page.locator("canvas").evaluate((canvas) => ({
    width: canvas.width,
    height: canvas.height,
    rect: canvas.getBoundingClientRect().toJSON(),
  }));
  check(canvasInfo.width > 0 && canvasInfo.height > 0, "WebGL canvas имеет нулевой размер.");

  const checkpoints = [0, 5, 9, 13, 17, 20, 22.7, 25.5, 28.5, 30.5, 34.5, 39.5, 43.5, 47, 50, 53.8, 56.5, 60.5, 65, 67, 70.5, 74.7, 77.5, 80.5, 82.5, 85, 87, 90.5, 92, 94, 97, 99];
  for (const second of checkpoints) {
    await page.evaluate((time) => window.__animationQA.seek(time), second);
    await page.waitForTimeout(90);
    if (runtimeErrors.length) {
      throw new Error(\`Runtime error на отметке \${second}s:\\n\${runtimeErrors.join("\\n\\n")}\`);
    }
  }
  check(runtimeErrors.length === 0, \`Browser runtime ошибки:\\n\${runtimeErrors.join("\\n\\n")}\`);
  console.log(\`PASS: HTML, DOM ids, ESLint no-undef, \${audioMap.size} MP3, \${cues.length} voice cues, \${shots.length} camera shots.\`);
  console.log(\`PASS: WebGL started; tested \${checkpoints.length} timeline checkpoints (\${checkpoints.join(", ")} sec).\`);
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
