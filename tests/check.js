// Run: node tests/check.js  (needs Playwright with Chromium)
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path"), assert = require("assert");
const LS = "transfer-planner-v1";
const seed = {
  rev: 1, docs: [], schol: [], aid: [], tasks: [], ach: [], recs: [], letters: [], courses: [],
  unis: [{ id: "a", n: "Alpha", status: "Not started", reqs: [{ t: "Form", d: false }], cost: {} },
         { id: "b", n: "Beta", status: "Not started", deadline: "2030-01-01", reqs: [], cost: {} }],
  essays: [{ id: "x", ref: "u:a", prompt: "Why", limit: "", unit: "Words", s: "Not started", due: "", text: "" }],
};
const checks = {
  async "essay draft survives closing the tab mid-typing"({ open, ctx }) {
    const p = await open("essays");
    await p.click("summary:has-text('Why')");
    await p.getByLabel("Essay draft").pressSequentially("half a sentence");
    await p.close({ runBeforeUnload: true });
    const q = await open("essays", false);
    assert.equal((await q.evaluate(k => JSON.parse(localStorage[k]), LS)).essays[0].text, "half a sentence");
  },
  async "a second open tab does not overwrite the first"({ open }) {
    const a = await open("tasks"), b = await open("tasks", false);
    const add = async (p, t) => { await p.getByLabel("New task").fill(t); await p.click("text=Add task"); };
    await add(a, "from A"); await b.waitForTimeout(200); await add(b, "from B");
    assert.deepEqual((await b.evaluate(k => JSON.parse(localStorage[k]), LS)).tasks.map(t => t.t), ["from A", "from B"]);
  },
  async "a failed save is reported, not shown as saved"({ open }) {
    const p = await open("tasks");
    await p.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("quota"); }; });
    await p.getByLabel("New task").fill("t"); await p.click("text=Add task"); await p.waitForTimeout(600);
    assert.match(await p.textContent("#saved"), /not saved/i);
  },
  async "calendar text escapes semicolons"({ open }) {
    const p = await open("calendar");
    assert.equal(await p.evaluate(() => icsEsc("a;b,c\\d")), "a\\;b\\,c\\\\d");
  },
  async "a backup with incomplete courses does not break the app"({ open }) {
    const p = await open("profile");
    await p.setInputFiles("#imp", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ unis: seed.unis, courses: [{ id: "c", n: "Calc" }] })) });
    await p.waitForTimeout(200); await p.goto(p.url().split("#")[0] + "#courses"); await p.reload();
    assert.ok(await p.locator("summary:has-text('Calc')").count());
  },
  async "Tab moves to the next field after an edit"({ open }) {
    const p = await open("essays");
    await p.click("summary:has-text('Why')");
    await p.getByLabel("Limit", { exact: true }).pressSequentially("650");
    await p.keyboard.press("Tab"); await p.waitForTimeout(100); await p.keyboard.type("Prompt!");
    assert.match(await p.getByLabel("Essay prompt").inputValue(), /Prompt!/);
  },
  async "clicking another field after an edit keeps the click"({ open }) {
    const p = await open("essays");
    await p.click("summary:has-text('Why')");
    await p.getByLabel("Limit", { exact: true }).pressSequentially("650");
    await p.getByLabel("Essay draft").click(); await p.waitForTimeout(100); await p.keyboard.type("Hello");
    assert.equal(await p.getByLabel("Essay draft").inputValue(), "Hello");
  },
  async "a button clicked straight after an edit still works"({ open }) {
    const p = await open("essays");
    await p.click("summary:has-text('Why')");
    await p.getByLabel("Limit", { exact: true }).pressSequentially("650");
    await p.locator("button:has-text('Add essay')").click({ delay: 80 }); await p.waitForTimeout(200);
    assert.equal((await p.evaluate(k => JSON.parse(localStorage[k]), LS)).essays.length, 2);
  },
  async "a typed date is kept and focus stays on that school after re-sorting"({ open }) {
    const p = await open("universities");
    await p.click("summary:has-text('Alpha')");
    const alpha = p.locator("details.card", { hasText: "Alpha" });
    await alpha.getByLabel("Application deadline").focus();
    await p.keyboard.type("01022029"); await p.waitForTimeout(100);
    assert.equal(await alpha.getByLabel("Application deadline").inputValue(), "2029-01-02");
    assert.equal(await p.locator("details.card").first().locator(".t").first().textContent(), "Alpha");
    assert.ok(await alpha.getByLabel("Application deadline").evaluate(e => e === document.activeElement));
  },
  async "every tab opens without errors"({ open }) {
    const p = await open("overview"), errs = []; p.on("pageerror", e => errs.push(e.message));
    for (const v of await p.evaluate(() => Object.keys(VIEWS))) { await p.click(`#nav a[href="#${v}"]`); await p.waitForSelector("#main h1"); }
    assert.deepEqual(errs, []);
  },
};
(async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"));
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(html); }).listen(0);
  const url = "http://localhost:" + srv.address().port + "/", browser = await chromium.launch();
  let bad = 0;
  for (const [name, fn] of Object.entries(checks)) {
    const ctx = await browser.newContext(); ctx.setDefaultTimeout(4000);
    await ctx.route(/fonts\./, r => r.abort());
    const open = async (view, fresh = true) => {
      const p = await ctx.newPage(); await p.goto(url + "#" + view);
      if (fresh) { await p.evaluate(([k, v]) => { localStorage[k] = v; }, [LS, JSON.stringify(seed)]); await p.reload(); }
      return p;
    };
    try { await fn({ open, ctx }); console.log("ok    " + name); }
    catch (e) { bad++; console.log("FAIL  " + name + "\n      " + String(e.message).split("\n").slice(0, 3).join(" ")); }
    await ctx.close();
  }
  await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
})();
