"use client";
import { useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  FlaskConical,
  Loader2,
  Play,
  XCircle,
} from "lucide-react";
import type { EvaluationResult } from "../lib/types";
import type { DetailedEvaluationResult } from "../lib/evaluation";
import { api, errorMessage, formatTime, rate } from "./api";
import { EmptyState, InlineError } from "./ui";

export default function EvaluationsView({
  evaluations,
  onChange,
}: {
  evaluations: (EvaluationResult & Partial<DetailedEvaluationResult>)[];
  onChange: () => void;
}) {
  const [mode, setMode] = useState<"contract" | "live">("contract");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const sorted = [...evaluations].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  const result = sorted.find((e) => e.id === selected) || sorted[0];
  async function run() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await api<
        | EvaluationResult
        | { queued?: boolean; id?: string; taskId?: string; message?: string }
      >("/api/evaluations", {
        method: "POST",
        body: { mode },
        timeout: 180000,
      });
      if ("id" in response && response.id) setSelected(response.id);
      setNotice(
        "message" in response && response.message
          ? response.message
          : "queued" in response && response.queued
            ? "评测已加入后台队列，完成后会显示实际结果。"
            : "评测请求已处理，结果会显示在下方。",
      );
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content">
      <div className="page-title">
        <div>
          <span className="eyebrow">让结果有据可查</span>
          <h1>评测</h1>
          <p>固定任务集、逐项结果和明确的统计口径。</p>
        </div>
      </div>
      <div className="evaluation-run">
        <FlaskConical size={27} />
        <div>
          <h3>运行一次评测</h3>
          <p>
            {mode === "contract"
              ? "检查路由、授权、记忆和任务恢复等工程规则。"
              : "用当前模型运行 50 个原有案例和 20 个新增实务任务，会使用模型额度。"}
          </p>
        </div>
        <select
          value={mode}
          onChange={(e) => setMode(e.target.value as "contract" | "live")}
          disabled={busy}
          aria-label="评测模式"
        >
          <option value="contract">工程行为评测</option>
          <option value="live">真实模型任务评测</option>
        </select>
        <button className="button primary" disabled={busy} onClick={run}>
          {busy ? <Loader2 className="spin" size={16} /> : <Play size={16} />}{" "}
          {busy ? "正在运行" : "开始评测"}
        </button>
      </div>
      <InlineError error={error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {result ? (
        <>
          <div className="toolbar">
            <h2>
              {result.mode === "live" ? "真实模型任务结果" : "工程行为结果"}
            </h2>
            <select
              value={result.id}
              onChange={(e) => setSelected(e.target.value)}
              aria-label="选择评测记录"
            >
              {sorted.map((e) => (
                <option value={e.id} key={e.id}>
                  {formatTime(e.createdAt)} ·{" "}
                  {e.mode === "live" ? "真实模型" : "工程行为"} · {e.passed}/
                  {e.total}
                </option>
              ))}
            </select>
          </div>
          {result.status === "running" && (
            <p className="notice" role="status">
              评测仍在执行，已检查 {result.cases.length} / {result.total}{" "}
              项。下方为目前的结果。
            </p>
          )}
          <div className="metric-grid">
            <div className="metric-card">
              <span>通过案例</span>
              <strong>
                {result.passed}
                <small> / {result.total}</small>
              </strong>
            </div>
            <div className="metric-card">
              <span>
                {result.mode === "contract" ? "工程规则通过率" : "任务完成率"}
              </span>
              <strong>
                {rate(
                  result.mode === "contract"
                    ? result.contractPassRate
                    : result.taskCompletionRate,
                )}
              </strong>
              <small>
                {result.mode === "contract"
                  ? `${result.passed} / ${result.total} 项`
                  : result.samples
                    ? `${result.samples.taskPassed} / ${result.samples.taskEligible} 项符合统计条件`
                    : "未记录样本数"}
              </small>
            </div>
            <div className="metric-card">
              <span>工具调用成功率</span>
              <strong>
                {result.mode === "contract"
                  ? "不适用"
                  : rate(result.toolSuccessRate)}
              </strong>
              {result.mode === "live" && (
                <small>
                  {result.samples
                    ? `${result.samples.toolSuccesses} / ${result.samples.toolAttempts} 次调用`
                    : "未记录样本数"}
                </small>
              )}
            </div>
            <div className="metric-card">
              <span>交接正确率</span>
              <strong>
                {result.mode === "contract"
                  ? "不适用"
                  : rate(result.handoffAccuracy)}
              </strong>
              {result.mode === "live" && (
                <small>
                  {result.samples
                    ? `${result.samples.handoffCorrect} / ${result.samples.handoffChecks} 项标注检查`
                    : "未记录样本数"}
                </small>
              )}
            </div>
          </div>
          {result.mode === "live" && result.groups && (
            <div className="metric-grid" aria-label="分组评测结果">
              {(["baseline", "practical"] as const).map(key => {
                const group = result.groups![key];
                return <div className="metric-card" key={key}>
                  <span>{key === "baseline" ? "原有 50 题" : "新增 20 题"}</span>
                  <strong>{group.passed}<small> / {group.checked} 项已测案例通过</small></strong>
                  <small>业务完成 {group.taskPassed}/{group.taskEligible} · 工具成功 {group.toolSuccesses}/{group.toolAttempts} · 转交正确 {group.handoffCorrect}/{group.handoffChecks}</small>
                </div>;
              })}
            </div>
          )}
          <p className="muted small">
            {result.mode === "contract"
              ? "工程评测用于检查程序行为，不作为真实模型任务完成率。"
              : "比率根据本次实际任务、工具调用和交接记录计算；没有对应样本时显示“尚无数据”。"}
            {result.definition && <span> {result.definition}</span>}
          </p>
          <div className="evaluation-cases">
            {result.cases.map((item) => (
              <article className="evaluation-case" key={item.id}>
                {item.passed ? (
                  <CheckCircle2 className="success-text" size={19} />
                ) : (
                  <XCircle className="error-text" size={19} />
                )}
                <div>
                  <div>
                    <strong>{item.id}</strong>
                    <span>{item.category}</span>
                  </div>
                  <p>{item.detail}</p>
                  {item.prompt && <details>
                    <summary>题目与答复</summary>
                    <p>{item.prompt}</p>
                    {item.answer && <p style={{whiteSpace:"pre-wrap"}}>{item.answer}</p>}
                  </details>}
                  {item.taskId && <small>任务编号 {item.taskId}</small>}
                </div>
                <span
                  className={`case-result ${item.passed ? "pass" : "fail"}`}
                >
                  {item.passed ? "通过" : "未通过"}
                </span>
              </article>
            ))}
          </div>
        </>
      ) : (
        <EmptyState icon={<ClipboardCheck size={30} />} title="还没有评测记录">
          运行后会展示实际结果；不会预填任务数量或成功率。
        </EmptyState>
      )}
    </div>
  );
}
