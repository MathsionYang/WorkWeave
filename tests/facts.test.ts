import assert from "node:assert/strict";
import test from "node:test";
import {
  adjudicateTestStatus,
  asProjectId,
  asSessionId,
  extractReportInsights,
  parseSubmissionFacts,
  parseTestResult
} from "@workweave/core";

const sessionId = asSessionId("s1");
const projectId = asProjectId("project-a");

test("Jest 失败输出裁决为 failed 并保留失败原因", () => {
  const fact = parseTestResult({
    sessionId,
    projectId,
    command: "npx jest",
    output: "Tests: 1 failed, 3 passed\n  ● auth › rejects invalid token\n  AssertionError: expected 401",
    exitCode: 1
  });
  assert.equal(fact.status, "failed");
  assert.equal(fact.type, "jest");
  assert.ok(fact.failureReason?.includes("failed"));
});

test("截断输出不得判 passed", () => {
  const fact = parseTestResult({
    sessionId,
    projectId,
    command: "npx vitest run",
    output: "Tests: 3 passed",
    truncated: true
  });
  assert.equal(fact.status, "failed");
  assert.ok(fact.failureReason?.includes("truncated"));
});

test("pytest 全部通过裁决为 passed", () => {
  const fact = parseTestResult({
    sessionId,
    projectId,
    command: "pytest -q",
    output: "5 passed in 1.20s"
  });
  assert.equal(fact.status, "passed");
  assert.equal(fact.type, "pytest");
});

test("Cargo 成功摘要中的零失败不会生成修复待办", () => {
  const fact = parseTestResult({
    sessionId,
    projectId,
    command: "cargo test --lib",
    output: "test result: ok. 17 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
    exitCode: 0
  });
  const report = extractReportInsights({
    sessions: [], classifications: [], tests: [fact], submissions: [], research: []
  });
  assert.equal(report.nextSteps.some((step) => step.includes("修复失败测试")), false);
  assert.equal(fact.status, "passed");
  assert.equal(fact.type, "cargo-test");
});

test("Cargo 和 Go 测试命令按完整单词识别", () => {
  const parse = (command: string) => parseTestResult({ sessionId, projectId, command, output: "1 passed" });
  assert.equal(parse("cargo  test").type, "cargo-test");
  assert.equal(parse("go test ./...").type, "go-test");
  assert.equal(parse("echo cargo tester").status, "not-run");
});

test("零计数不提供通过或失败证据，保留真实失败行", () => {
  const parse = (output: string) => parseTestResult({ sessionId, projectId, command: "pytest", output });
  assert.equal(parse("17 passed, 0 failed").status, "passed");
  assert.equal(parse("17 passed, 0 failed, 0 skipped").status, "passed");
  assert.equal(parse("17 passed, 0 failed, 1 skipped").status, "blocked");
  assert.equal(parse("17 passed, 0 failed, exit code 0\nskipped after setup").status, "blocked");
  assert.equal(parse("0 passed").status, "not-run");
  assert.equal(parse("0 passed, 0 failed").status, "not-run");
  const failed = parse("17 passed, 0 failed\n1 failed, 2 passed");
  assert.equal(failed.status, "failed");
  assert.equal(failed.failureReason, "1 failed, 2 passed");
});

test("Cargo 空测试集不算通过，也不掩盖其他测试集的结果", () => {
  const empty = "test result: ok. 0 passed; 0 failed; 0 ignored";
  const parse = (output: string) => parseTestResult({ sessionId, projectId, command: "cargo test", output });
  assert.equal(parse(empty).status, "not-run");
  assert.equal(parse("test result: ok. 2 passed; 0 failed\n" + empty).status, "passed");
});

test("零失败不能覆盖非零退出码或截断标记", () => {
  const input = { sessionId, projectId, command: "pytest", output: "17 passed, 0 failed" };
  assert.equal(parseTestResult({ ...input, exitCode: 1 }).failureReason, "exit code 1");
  assert.match(parseTestResult({ ...input, truncated: true }).failureReason ?? "", /truncated/);
});

test("无测试命令时裁决为 not-run", () => {
  const fact = parseTestResult({
    sessionId,
    projectId,
    command: "echo hello",
    output: "hello"
  });
  assert.equal(fact.status, "not-run");
});

test("四态裁决优先级：失败 > 通过 > 阻塞 > 未执行", () => {
  assert.equal(adjudicateTestStatus({ failedEvidence: true, passedEvidence: true, blockedEvidence: true }), "failed");
  assert.equal(adjudicateTestStatus({ failedEvidence: false, passedEvidence: true, blockedEvidence: true }), "passed");
  assert.equal(adjudicateTestStatus({ failedEvidence: false, passedEvidence: false, blockedEvidence: true }), "blocked");
  assert.equal(adjudicateTestStatus({ failedEvidence: false, passedEvidence: false, blockedEvidence: false }), "not-run");
});

test("提交与回退事实按提交标识去重", () => {
  const output = "[main 1a2b3c4] fix login\n 1 file changed";
  const first = parseSubmissionFacts({ sessionId, command: "git commit -m fix", output });
  const second = parseSubmissionFacts({ sessionId, command: "git commit -m fix", output });
  assert.ok(first.some((fact) => fact.kind === "commit"));
  assert.ok(first.some((fact) => fact.kind === "file-change"));
  assert.equal(
    first.find((fact) => fact.kind === "commit")?.dedupKey,
    second.find((fact) => fact.kind === "commit")?.dedupKey
  );
});

test("回退事实可单独识别", () => {
  const facts = parseSubmissionFacts({
    sessionId,
    command: "git revert 1a2b3c4",
    output: "[main 5d6e7f8] Revert \"fix login\""
  });
  assert.ok(facts.some((fact) => fact.kind === "revert"));
});