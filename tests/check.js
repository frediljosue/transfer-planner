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
    await p.click("text=Replace my data"); await p.goto(p.url().split("#")[0] + "#courses"); await p.reload();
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
  async "importing asks first, and Cancel keeps everything"({ open, data }) {
    const p = await open("profile"), before = await data(p);
    const file = { name: "b.json", mimeType: "application/json", buffer: Buffer.from('{"unis":[]}') };
    await p.setInputFiles("#imp", file); await p.click("text=Cancel");
    assert.deepEqual(await data(p), before);
    await p.setInputFiles("#imp", file); await p.click("text=Replace my data");
    assert.equal((await data(p)).unis.length, 0);
  },
  async "renaming a university updates its tasks and aid, and a blank name is refused"({ open, data }) {
    const p = await open("universities", true, { tasks: [{ id: "t", t: "Call", rel: "Alpha", due: "", pri: "Low", done: false }], aid: [{ id: "f", n: "FAFSA", s: "Not started", uni: "Alpha" }] });
    await p.click("summary:has-text('Alpha')");
    const name = p.locator('[data-k="ua"]').getByLabel("University name");
    await name.fill(""); await name.press("Tab"); assert.equal(await name.inputValue(), "Alpha");
    await name.fill("Gamma"); await name.press("Tab"); await p.waitForSelector("summary:has-text('Gamma')");
    const d = await data(p); assert.deepEqual([d.unis[0].n, d.tasks[0].rel, d.aid[0].uni], ["Gamma", "Gamma", "Gamma"]);
  },
  async "a task can be edited, and keeps a link to a deleted school"({ open, data }) {
    const p = await open("tasks", true, { tasks: [{ id: "t", t: "Cal", rel: "Gone", due: "", pri: "Low", done: false }] });
    await p.click('[data-k="tt"] >> text=Edit');
    const f = p.locator('[data-k="tt"] .fields');
    await f.getByLabel("Task").fill("Call"); await f.getByLabel("Priority").selectOption("High"); await f.getByLabel("Due date").fill("2030-02-03");
    await p.click('[data-k="tt"] >> text=Close');
    const t = (await data(p)).tasks[0]; assert.deepEqual([t.t, t.pri, t.due, t.rel], ["Call", "High", "2030-02-03", "Gone"]);
    assert.equal(await p.locator('[data-k="tt"] .fields').count(), 0);
  },
  async "the backup reminder shows when due and clears after a download"({ open }) {
    const p = await open("overview");
    await p.evaluate(() => setLook("seen", 1)); assert.match(await p.textContent("#main"), /No backup yet/);
    await p.evaluate(() => setLook("backup", "2020-01-01"));
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("text=Download backup")]);
    assert.equal(JSON.parse(fs.readFileSync(await dl.path())).unis.length, 2);
    await p.waitForSelector("text=Last backup: today"); assert.equal(await p.locator("text=Download backup").count(), 0);
  },
  async "Waitlisted and Enrolled count as submitted"({ open }) {
    const p = await open("overview", true, { unis: ["Waitlisted", "Enrolled"].map((s, i) => ({ id: "w" + i, n: s, status: s, deadline: "2020-01-01", top: true, reqs: [], cost: {} })) });
    assert.equal(await p.locator(".stat", { hasText: "Submitted or later" }).locator("b").textContent(), "2");
    assert.deepEqual(await p.evaluate(() => [overdueCount(), prioItems().length]), [0, 0]);
  },
  async "undo brings back a deleted university with all its links"({ open, data }) {
    const p = await open("universities", true, { courses: [{ id: "c", n: "Calc", s: "Still needed", uses: ["a"], acc: [] }] }), before = await data(p);
    await p.click("summary:has-text('Alpha')"); await p.click('[data-k="ua"] >> text=Delete university'); await p.click("text=Tap again to delete");
    assert.equal((await data(p)).essays[0].ref, "");
    await p.click("text=Undo"); const after = await data(p);
    assert.deepEqual([after.unis[0].n, after.essays[0].ref, after.courses[0].uses, after.unis.length], ["Alpha", "u:a", ["a"], before.unis.length]);
  },
  async "undo is withdrawn after another change"({ open }) {
    const p = await open("tasks", true, { tasks: [{ id: "t", t: "Old", rel: "", due: "", pri: "Low", done: false }] });
    await p.click('[data-k="tt"] >> text=Delete'); await p.click("text=Tap again to delete"); await p.waitForSelector(".undo");
    await p.getByLabel("New task").fill("New"); await p.click("text=Add task");
    assert.equal(await p.locator(".undo").isVisible(), false);
  },
  async "undo reverses an import"({ open, data }) {
    const p = await open("profile");
    await p.setInputFiles("#imp", { name: "b.json", mimeType: "application/json", buffer: Buffer.from('{"unis":[]}') });
    await p.click("text=Replace my data"); assert.equal((await data(p)).unis.length, 0);
    await p.click(".undo"); assert.equal((await data(p)).unis.length, 2);
    assert.ok(await p.locator("text=No backup yet").count());
  },
  async "the phone menu opens, navigates and closes"({ open }) {
    const p = await open("overview"); await p.setViewportSize({ width: 390, height: 760 });
    const link = p.locator('#nav a[href="#calendar"]');
    assert.equal(await link.isVisible(), false);
    await p.click(".menubtn");
    await p.waitForTimeout(300); assert.match(await p.locator(".menubtn").evaluate(b => getComputedStyle(b).backgroundColor), /0\.12/); // stays readable while pressed
    await p.keyboard.press("Escape"); assert.equal(await link.isVisible(), false);
    await p.click(".menubtn"); await link.click(); await p.waitForSelector("h1:has-text('Calendar')");
    assert.equal(await link.isVisible(), false);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  },
  async "the app opens offline after one visit, and its icons load"({ open, ctx }) {
    const p = await open("tasks");
    await p.evaluate(() => navigator.serviceWorker.ready);
    const sizes = await p.evaluate(async () => { const m = await (await fetch("manifest.webmanifest")).json(); return Promise.all(m.icons.map(async i => { const b = await createImageBitmap(await (await fetch(i.src)).blob()); return b.width + "x" + b.height === i.sizes; })); });
    assert.deepEqual(sizes, [true, true]);
    await ctx.setOffline(true); await p.reload(); assert.equal(await p.locator("h1").first().textContent(), "Tasks & Deadlines");
  },
  async "a one-line field survives closing the tab mid-typing"({ open, data }) {
    const p = await open("aid", true, { aid: [{ id: "f", n: "FAFSA", s: "Not started", note: "" }] });
    await p.getByLabel("Notes").pressSequentially("call office"); await p.close({ runBeforeUnload: true });
    assert.equal((await data(await open("aid", false))).aid[0].note, "call office");
  },
  async "a bad link keeps the saved one"({ open, data }) {
    const p = await open("universities", true, { unis: [{ ...seed.unis[0], portal: "https://old.edu" }] });
    await p.click("summary:has-text('Alpha')"); const f = p.getByLabel("Application portal link");
    await f.fill("www.new.edu"); await f.press("Tab");
    assert.equal(await f.inputValue(), "https://old.edu"); assert.equal((await data(p)).unis[0].portal, "https://old.edu");
    await f.fill(""); await f.press("Tab"); assert.equal((await data(p)).unis[0].portal, "");
  },
  async "unreadable saved data is kept and reported"({ open }) {
    const p = await open("tasks"), bad = '{"unis":[{"n":"MIT"';
    await p.evaluate(([k, v]) => { localStorage[k] = v; }, [LS, bad]); await p.reload();
    await p.getByLabel("New task").fill("x"); await p.click("text=Add task"); await p.reload();
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("text=Download damaged data")]);
    assert.equal(fs.readFileSync(await dl.path(), "utf8"), bad);
    await p.click("text=Discard it"); await p.click("text=Tap again to delete"); await p.reload();
    assert.equal(await p.locator("text=could not be read").count(), 0);
  },
  async "damaged backups are cleaned or refused, never blank the app"({ open, data }) {
    const p = await open("profile"), before = await data(p);
    const give = o => p.setInputFiles("#imp", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(o)) });
    await give({ unis: [], schol: [{ id: "s", n: 5 }, { id: "t", n: 6 }], essays: [{ id: "e", prompt: 7 }] });
    await p.waitForSelector("text=not a valid backup"); assert.deepEqual(await data(p), before);
    await give({ unis: [null], schol: [null, { id: "s", n: "Kept" }] }); await p.click("text=Replace my data"); await p.reload();
    assert.deepEqual((await data(p)).schol.map(x => x.n), ["Kept"]); assert.ok(await p.locator("#main h1").count());
  },
  async "a save in another tab keeps half-typed text here"({ open, data }) {
    const add = async t => { const b = await open("tasks", false); await b.getByLabel("New task").fill(t); await b.click("text=Add task"); };
    const a = await open("universities"); await a.locator("#newuni").pressSequentially("half"); await add("one");
    await a.waitForFunction(() => S.tasks.length === 1); await a.keyboard.type(" typed");
    assert.equal(await a.inputValue("#newuni"), "half typed");
    await a.fill("#newuni", ""); await a.evaluate(() => { OPEN.ua = OPEN["ua-e"] = true; render(); });
    const f = a.locator('[data-k="ua"]').getByLabel("Recommendation letters"); assert.ok(await f.isVisible());
    await f.pressSequentially("Dr. L"); await add("two"); await a.waitForFunction(() => S.tasks.length === 2);
    const d = await data(a); assert.deepEqual([d.unis[0].recs, d.tasks.length], ["Dr. L", 2]);
  },
  async "dates refresh on a new day"({ open }) {
    const p = await open("overview"); await p.clock.install({ time: new Date("2030-01-01T22:00:00") });
    await p.goto(p.url().split("#")[0] + "#tasks"); await p.reload();
    await p.evaluate(() => { S.tasks.push({ id: "t", t: "X", rel: "", due: "2030-01-02", pri: "Low", done: false }); save(); render(); });
    assert.match(await p.textContent('[data-k="tt"]'), /tomorrow/);
    await p.clock.fastForward("30:00:00"); assert.match(await p.textContent('[data-k="tt"]'), /1 day overdue/);
  },
  async "a new school or task shows even when a filter is on"({ open }) {
    const p = await open("universities"); await p.getByLabel("Filter by status").selectOption("Submitted");
    await p.fill("#newuni", "NewU"); await p.click("text=Add university"); assert.equal(await p.locator("summary:has-text('NewU')").count(), 1);
    await p.click('#nav a[href="#tasks"]'); await p.click(".chip:has-text('Completed')");
    await p.getByLabel("New task").fill("Fresh"); await p.click("text=Add task"); assert.equal(await p.locator('.dl:has-text("Fresh")').count(), 1);
  },
  async "synced version: another device's update keeps typed text, and failed saves retry"({ open, ctx }) {
    await ctx.addInitScript(() => {
      let doc = null, cb; const sort = v => Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
      window.push = d => { doc = sort(d); cb({ exists: true, data: () => doc }); }; window.remote = () => doc;
      window.claude = { use: n => Promise.resolve(n !== "db" ? null : { doc: () => ({
        set: d => window.offline ? Promise.reject(Error("x")) : (push(JSON.parse(JSON.stringify(d))), Promise.resolve()),
        onSnapshot: f => { cb = f; setTimeout(() => f({ exists: !!doc, data: () => doc })); } }) }) };
    });
    const p = await open("essays"); await p.waitForFunction(() => remote());
    await p.click("summary:has-text('Why')"); const t = p.getByLabel("Essay draft"); await t.pressSequentially("mine");
    await p.evaluate(() => { const d = JSON.parse(JSON.stringify(remote())); d.rev++; d.tasks.push({ id: "z", t: "phone", rel: "", due: "", pri: "Low", done: false }); push(d); });
    await p.keyboard.type(" too"); await t.blur();
    await p.waitForFunction(() => remote().essays[0].text === "mine too" && remote().tasks.length === 1);
    await p.clock.install(); await p.evaluate(() => { window.offline = true; S.profile.major = "Bio"; save(); });
    await p.clock.fastForward(1000); await p.evaluate(() => { window.offline = false; }); await p.clock.fastForward(11000);
    await p.waitForFunction(() => remote().profile.major === "Bio");
  },
  async "every tab opens without errors"({ open }) {
    const p = await open("overview"), errs = []; p.on("pageerror", e => errs.push(e.message));
    for (const v of await p.evaluate(() => Object.keys(VIEWS))) { await p.click(`#nav a[href="#${v}"]`); await p.waitForSelector("#main h1"); }
    assert.deepEqual(errs, []);
  },
};
(async () => {
  const types = { html: "text/html", js: "text/javascript", png: "image/png", webmanifest: "application/manifest+json" };
  const srv = http.createServer((q, r) => { 
    const f = path.basename(new URL(q.url, "http://x").pathname) || "index.html", full = path.join(__dirname, "..", f);
    if (!fs.existsSync(full)) { r.statusCode = 404; return r.end(); }
    r.setHeader("content-type", types[f.split(".").pop()] || "text/plain"); r.end(fs.readFileSync(full));
  }).listen(0);
  const url = "http://localhost:" + srv.address().port + "/", browser = await chromium.launch();
  let bad = 0;
  await Promise.all(Object.entries(checks).map(async ([name, fn]) => {
    const ctx = await browser.newContext(); ctx.setDefaultTimeout(8000);
    await ctx.route(/fonts\./, r => r.abort());
    const data = p => p.evaluate(k => JSON.parse(localStorage[k]), LS);
    const open = async (view, fresh = true, more = {}) => {
      const p = await ctx.newPage(); await p.goto(url + "#" + view);
      if (fresh) { await p.evaluate(([k, v]) => { localStorage[k] = v; }, [LS, JSON.stringify({ ...seed, ...more })]); await p.reload(); }
      return p;
    };
    try { await fn({ open, ctx, data }); console.log("ok    " + name); }
    catch (e) { bad++; console.log("FAIL  " + name + "\n      " + String(e.message).split("\n").slice(0, 3).join(" ")); }
    await ctx.close();
  }));
  await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
})();
