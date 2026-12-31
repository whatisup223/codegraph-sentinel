import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodeGraphDB } from "../dist/indexer/graph-db.js";
import { runScopedSyntaxGate } from "../dist/indexer/syntax-gate.js";

const tmp = path.join(os.tmpdir(), `cg-tests-${Date.now()}`);
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

try {
  // 1. PHP mixed template with {$var} interpolation, inline <script>, SQL READ/WRITE, and dynamic call
  fs.writeFileSync(
    path.join(tmp, "service.php"),
    `<?php
class MailService {
    public function sendMail($to) {
        $sql = "INSERT INTO mail_logs (recipient) VALUES ('{$to}')";
        return $sql;
    }
}
function helperFn($id) {
    $svc = new MailService();
    $res = "SELECT * FROM users WHERE id = {$id}";
    $svc->sendMail('a@b.com');
    return $res;
}
?>
<script>
function clientBoot() {
    fetch('/api/send.php');
}
</script>
`,
  );

  // 2. TypeScript file with interface + class + type
  fs.writeFileSync(
    path.join(tmp, "user.ts"),
    `export interface UserDTO { id: number; name: string; }
export type UserId = number;
export class UserService {
  findUser(id: UserId): UserDTO { return { id, name: "a" }; }
}
`,
  );

  // 3. Python file with class + typed param call
  fs.writeFileSync(
    path.join(tmp, "notifier.py"),
    `class Notifier:
    def push(self, msg: str):
        return msg

def trigger(n: Notifier):
    return n.push("ok")
`,
  );

  // 4. Circular import pair for Architecture Health
  fs.writeFileSync(path.join(tmp, "a.js"), `import { bFn } from './b.js'; export function aFn() { return bFn(); }\n`);
  fs.writeFileSync(path.join(tmp, "b.js"), `import { aFn } from './a.js'; export function bFn() { return aFn(); }\n`);

  const db = new CodeGraphDB(tmp);
  const res = db.indexWorkspace(true);

  assert.equal(res.stats.totalFiles, 5, "Expected 5 indexed files");

  // Verify PHP + JS-in-PHP
  const mailSym = db.getSymbolByIdOrName("sendMail");
  assert.ok(mailSym, "PHP method sendMail should be indexed");
  assert.equal(mailSym.language, "php");

  const jsInline = db.searchSymbols("clientBoot", 5).find((s) => s.name === "clientBoot");
  assert.ok(jsInline, "Inline <script> JS function clientBoot should be indexed");
  assert.equal(jsInline.language, "javascript");

  // Verify READ/WRITE SQL classification
  const mailRw = db.getTableReadWrite("mail_logs");
  assert.ok(mailRw.writes.length >= 1, "mail_logs should have WRITE query");
  const userRw = db.getTableReadWrite("users");
  assert.ok(userRw.reads.length >= 1, "users should have READ query");

  // Verify zero cross-language false call edges
  const cross = db.db
    .prepare(
      "SELECT COUNT(*) as c FROM edges e JOIN symbols s1 ON s1.id=e.source_id JOIN symbols s2 ON s2.id=e.target_id WHERE s1.language != s2.language AND e.kind NOT IN ('exposes','queries')",
    )
    .get();
  assert.equal(cross.c, 0, "Expected 0 cross-language false edges");

  // Verify Python typed param exact edge
  const pyNotify = db.getSymbolByIdOrName("trigger");
  assert.ok(pyNotify, "Python function trigger should be indexed");
  const pyCallee = db.getNeighbors(pyNotify.id).callees.find((c) => c.targetName === "push");
  assert.ok(pyCallee, "Python trigger -> push edge should exist");
  assert.equal(pyCallee.confidence, "exact", "Python typed param call should be exact");

  // Verify TypeScript interface/type/class
  const tsIface = db.searchSymbols("UserDTO", 5).find((s) => s.kind === "interface");
  assert.ok(tsIface, "TS interface UserDTO should be indexed");

  // Verify Architecture Health detects circular dependency
  const health = db.getArchitectureHealth();
  assert.ok(health.circularDependencies.length >= 1, "Should detect circular dependency a.js <-> b.js");

  // Verify scoped syntax gate
  const gate = runScopedSyntaxGate(tmp, ["service.php", "notifier.py"]);
  assert.equal(gate.length, 2);
  assert.ok(gate.every((g) => g.ok), "Valid PHP and Python files should pass syntax gate");

  db.close();
  console.log("ALL TESTS PASSED (8/8 checks)");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
