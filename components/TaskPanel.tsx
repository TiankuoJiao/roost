"use client";
import { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileCheck2,
  ListChecks,
  Loader2,
  RotateCw,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import type {
  Agent,
  Approval,
  PermissionScope,
  Task,
  Trace,
} from "../lib/types";
import { api, errorMessage, formatTime } from "./api";
import {
  activeStatuses,
  Avatar,
  EmptyState,
  InlineError,
  Modal,
  Spinner,
  StatusBadge,
} from "./ui";

export function ApprovalCard({
  approval,
  agent,
  onChange,
}: {
  approval: Approval;
  agent?: Agent;
  onChange: () => void;
}) {
  const [scope, setScope] = useState<PermissionScope>("once");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(decision: "approve" | "deny") {
    setBusy(true);
    setError("");
    try {
      await api(`/api/approvals/${encodeURIComponent(approval.id)}`, {
        method: "POST",
        body: { decision, scope },
      });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="approval-card">
      <div className="approval-heading">
        <span className="approval-icon">
          <ShieldCheck size={20} />
        </span>
        <div>
          <strong>这一步需要你确认</strong>
          <small>
            {agent?.name || "助手"} · {approval.action.name}
          </small>
        </div>
      </div>
      <p>{approval.reason}</p>
      <details open>
        <summary>
          查看具体操作 <ChevronDown size={13} />
        </summary>
        <pre>{JSON.stringify(approval.action.args, null, 2)}</pre>
      </details>
      <label className="field-label" htmlFor={`scope-${approval.id}`}>
        授权有效范围
      </label>
      <select
        id={`scope-${approval.id}`}
        value={scope}
        onChange={(e) => setScope(e.target.value as PermissionScope)}
        disabled={busy}
      >
        <option value="once">仅这一次操作</option>
        <option value="session">本会话内的相同操作</option>
        <option value="permanent">永久保存此项授权</option>
      </select>
      <p className="muted small">
        {scope === "once"
          ? "只允许当前展示的这一步。"
          : scope === "session"
            ? "仅在当前会话内，允许这位助手使用完全相同的工具和参数。"
            : "允许这位助手再次使用完全相同的工具和参数，可在设置中撤销。"}
      </p>
      <InlineError error={error} />
      <div className="approval-actions">
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => decide("deny")}
        >
          <X size={15} />
          拒绝
        </button>
        <button
          className="button primary"
          disabled={busy}
          onClick={() => decide("approve")}
        >
          {busy ? <Loader2 className="spin" size={15} /> : <Check size={15} />}
          允许执行
        </button>
      </div>
    </article>
  );
}

export function TaskDetail({
  task,
  agents,
  approvals,
  onChange,
  compact = false,
}: {
  task: Task;
  agents: Agent[];
  approvals: Approval[];
  onChange: () => void;
  compact?: boolean;
}) {
  const [detail, setDetail] = useState<{ task: Task; events: Trace[] } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reconcile, setReconcile] = useState(false);
  const [result, setResult] = useState("");
  const [performed, setPerformed] = useState("yes");
  const [manualMinutes, setManualMinutes] = useState(
    task.manualMinutes === undefined ? "" : String(task.manualMinutes),
  );
  const [feedbackSaved, setFeedbackSaved] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const data = await api<{ task: Task; events: Trace[] }>(
          `/api/tasks/${encodeURIComponent(task.id)}`,
        );
        if (current) {
          setDetail(data);
          setError("");
        }
      } catch (e) {
        if (current) setError(errorMessage(e));
      }
    };
    setDetail(null);
    void load();
    const timer = setInterval(() => void load(), 4000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [task.id, task.status]);
  const current = detail?.task || task;
  const events = detail?.events || [];
  const agent = agents.find((a) => a.id === current.stack.at(-1)?.agentId);
  async function action(action: "cancel" | "retry" | "reconcile") {
    setBusy(true);
    setError("");
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "POST",
        body: {
          action,
          ...(action === "reconcile"
            ? { result: { ok: performed === "yes", output: result } }
            : {}),
        },
      });
      setReconcile(false);
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function saveFeedback() {
    if (!manualMinutes.trim()) return;
    const minutes = Number(manualMinutes);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 10080) {
      setError("请填写 0 至 10080 之间的分钟数。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "POST",
        body: { action: "feedback", manualMinutes: minutes },
      });
      setFeedbackSaved(true);
      onChange();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={`task-detail ${compact ? "compact" : ""}`}>
      <div className="section-heading">
        <h3>
          <ListChecks size={18} />
          任务进度
        </h3>
        <StatusBadge status={current.status} />
      </div>
      <p className="task-prompt">{current.prompt}</p>
      <div className="task-meta">
        <span>{formatTime(current.createdAt)}</span>
        <span>
          {current.turns} / {current.maxTurns} 轮
        </span>
      </div>
      {agent && (
        <div className="current-agent">
          <Avatar agent={agent} small />
          <span>
            当前由 <strong>{agent.name}</strong> 处理
          </span>
        </div>
      )}
      {current.wakeAt && (
        <p className="muted small">
          <Clock3 size={14} /> 计划继续时间：{formatTime(current.wakeAt)}
        </p>
      )}
      {approvals
        .filter((a) => a.taskId === current.id && a.status === "pending")
        .map((a) => (
          <ApprovalCard
            key={a.id}
            approval={a}
            agent={agents.find((agent) => agent.id === a.agentId)}
            onChange={onChange}
          />
        ))}
      {current.error && <p className="inline-error">{current.error}</p>}
      {current.result && (
        <div className="task-result">
          <h4>
            <FileCheck2 size={16} />
            任务结果
          </h4>
          <div className="prose">{current.result}</div>
        </div>
      )}
      <div className="timeline">
        {!detail && !error ? (
          <Spinner label="正在读取步骤" />
        ) : events.length ? (
          events.map((event) => (
            <div className={`timeline-item ${event.type}`} key={event.id}>
              <span className="timeline-dot">
                {event.type === "completed" ? (
                  <CheckCircle2 size={15} />
                ) : (
                  <span />
                )}
              </span>
              <div>
                <strong>{event.summary}</strong>
                <small>
                  {agents.find((a) => a.id === event.agentId)?.name ||
                    "任务服务"}{" "}
                  · {formatTime(event.createdAt)}
                </small>
                {Object.keys(event.data || {}).length > 0 && (
                  <details>
                    <summary>步骤详情</summary>
                    <pre>{JSON.stringify(event.data, null, 2)}</pre>
                  </details>
                )}
              </div>
            </div>
          ))
        ) : (
          <p className="muted small">任务步骤会记录在这里。</p>
        )}
      </div>
      <InlineError error={error} />
      {current.status === "completed" && !current.evaluation && (
        <div className="task-feedback">
          <label className="field-label">
            这项任务手动完成通常需要几分钟
            <span className="muted small">
              选填，用于记录你自己的时间收益。
            </span>
            <input
              type="number"
              min="0"
              max="10080"
              step="0.5"
              value={manualMinutes}
              onChange={(event) => {
                setManualMinutes(event.target.value);
                setFeedbackSaved(false);
              }}
              placeholder="不填写就不估算节省时间"
            />
          </label>
          <button
            className="button secondary small-button"
            disabled={busy || !manualMinutes.trim()}
            onClick={saveFeedback}
          >
            <Check size={14} />
            {feedbackSaved ? "已保存" : "记录用时"}
          </button>
        </div>
      )}
      <div className="task-actions">
        {activeStatuses.includes(current.status) && (
          <button
            className="button secondary small-button"
            disabled={busy}
            onClick={() => action("cancel")}
          >
            <Square size={13} />
            停止后续步骤
          </button>
        )}
        {current.status === "failed" && (
          <button
            className="button secondary small-button"
            disabled={busy}
            onClick={() => action("retry")}
          >
            <RotateCw size={14} />
            继续任务
          </button>
        )}
        {current.status === "uncertain" && (
          <button
            className="button secondary small-button"
            disabled={busy}
            onClick={() => setReconcile(true)}
          >
            <FileCheck2 size={14} />
            填写核对结果
          </button>
        )}
      </div>
      {reconcile && (
        <Modal
          title="核对操作结果"
          onClose={() => {
            if (!busy) setReconcile(false);
          }}
        >
          <p className="muted">
            请先查看实际文件或目标服务，再填写结果。系统会据此恢复任务。
          </p>
          <label className="field-label">
            实际结果
            <select
              value={performed}
              onChange={(e) => setPerformed(e.target.value)}
            >
              <option value="yes">确认操作已经执行成功</option>
              <option value="no">确认操作没有执行</option>
            </select>
          </label>
          <label className="field-label">
            核对说明
            <textarea
              rows={4}
              value={result}
              onChange={(e) => setResult(e.target.value)}
              placeholder="例如：已看到生成的报告，文件内容完整。"
            />
          </label>
          <InlineError error={error} />
          <button
            className="button primary"
            disabled={busy || !result.trim()}
            onClick={() => action("reconcile")}
          >
            {busy ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <Check size={16} />
            )}
            保存核对结果
          </button>
        </Modal>
      )}
    </section>
  );
}

export function TasksView({
  tasks,
  agents,
  approvals,
  onChange,
}: {
  tasks: Task[];
  agents: Agent[];
  approvals: Approval[];
  onChange: () => void;
}) {
  const [selected, setSelected] = useState("");
  const [filter, setFilter] = useState("all");
  const filtered = [...tasks]
    .filter(
      (t) =>
        filter === "all" ||
        (filter === "active"
          ? activeStatuses.includes(t.status)
          : t.status === filter),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const task = tasks.find((t) => t.id === selected) || filtered[0];
  return (
    <div className="page-content">
      <div className="page-title">
        <div>
          <span className="eyebrow">持续跟进</span>
          <h1>任务</h1>
          <p>查看正在进行的工作，以及每一步留下的记录。</p>
        </div>
        <select
          aria-label="筛选任务"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">全部任务</option>
          <option value="active">进行中</option>
          <option value="completed">已完成</option>
          <option value="uncertain">结果待核对</option>
          <option value="failed">未完成</option>
        </select>
      </div>
      {filtered.length ? (
        <div className="task-layout">
          <div className="task-list">
            {filtered.map((t) => (
              <button
                className={`task-list-item ${task?.id === t.id ? "selected" : ""}`}
                key={t.id}
                onClick={() => setSelected(t.id)}
              >
                <div>
                  <StatusBadge status={t.status} />
                  <small>{formatTime(t.createdAt)}</small>
                </div>
                <strong>{t.prompt}</strong>
                {t.evaluation && <span className="muted small">评测任务</span>}
              </button>
            ))}
          </div>
          {task && (
            <TaskDetail
              key={task.id}
              task={task}
              agents={agents}
              approvals={approvals}
              onChange={onChange}
            />
          )}
        </div>
      ) : (
        <EmptyState icon={<ListChecks size={29} />} title="还没有这类任务">
          在群里发出一个请求，助手会把进度和交付保存在这里。
        </EmptyState>
      )}
    </div>
  );
}
