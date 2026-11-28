"use client";
import { useEffect, useRef, useState } from "react";
import {
  Download,
  File as FileIcon,
  Folder,
  FolderOpen,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";
import type { Agent, Artifact } from "../lib/types";
import { API_BASE, api, bytes, errorMessage, formatTime } from "./api";
import { EmptyState, InlineError, Spinner } from "./ui";

interface WorkspaceFile {
  name: string;
  path: string;
  size: number;
  isDirectory: boolean;
}
export default function FilesView({ agents }: { agents: Agent[] }) {
  const [agentId, setAgentId] = useState(agents[0]?.id || "");
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [path, setPath] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!agentId && agents.length) setAgentId(agents[0].id);
  }, [agentId, agents]);
  useEffect(() => {
    if (!agentId) return;
    let active = true;
    setLoading(true);
    api<{ files: WorkspaceFile[]; artifacts: Artifact[] }>(
      `/api/files?${new URLSearchParams({ agentId, path })}`,
    )
      .then((data) => {
        if (active) {
          setFiles(data.files || []);
          setArtifacts(data.artifacts || []);
          setError("");
        }
      })
      .catch((e) => {
        if (active) {
          setFiles([]);
          setArtifacts([]);
          setError(errorMessage(e));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [agentId, path, version]);
  async function upload(file: File) {
    if (file.size > 1_000_000) {
      setError("每个文件最多 1 MB，请缩小文件后重试。");
      if (input.current) input.current.value = "";
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const form = new FormData();
      form.append("agentId", agentId);
      form.append("path", path);
      form.append("file", file);
      await api("/api/files", { method: "POST", body: form, timeout: 120000 });
      setNotice(`已上传 ${file.name}。可以在群里请这位助手处理。`);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  function download(filePath: string) {
    return `${API_BASE}/api/files/download?${new URLSearchParams({ agentId, path: filePath })}`;
  }
  return (
    <div className="page-content">
      <div className="page-title">
        <div>
          <span className="eyebrow">工作资料与交付</span>
          <h1>文件</h1>
          <p>每位助手都有自己的工作空间。单个上传文件最多 1 MB。</p>
        </div>
        <div className="button-row">
          <button
            className="button secondary"
            onClick={() => setVersion((v) => v + 1)}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? "spin" : ""} />
            刷新
          </button>
          <button
            className="button primary"
            disabled={busy || !agentId}
            onClick={() => input.current?.click()}
          >
            {busy ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <Upload size={16} />
            )}
            上传文件
          </button>
          <input
            hidden
            type="file"
            ref={input}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
            }}
          />
        </div>
      </div>
      <div className="toolbar">
        <label className="inline-field">
          工作空间
          <select
            value={agentId}
            onChange={(e) => {
              setAgentId(e.target.value);
              setPath("");
            }}
            aria-label="选择助手工作空间"
          >
            {agents.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <div className="breadcrumb">
          <button onClick={() => setPath("")}>
            <FolderOpen size={15} />
            工作目录
          </button>
          {path && (
            <>
              <span>/</span>
              <span>{path}</span>
            </>
          )}
        </div>
      </div>
      <InlineError error={error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {loading ? (
        <Spinner label="正在读取工作空间" />
      ) : files.length ? (
        <div className="file-table">
          <div className="file-table-head">
            <span>名称</span>
            <span>大小</span>
            <span>操作</span>
          </div>
          {files.map((file) => (
            <div className="file-row" key={file.path}>
              <div className="file-name">
                {file.isDirectory ? (
                  <Folder size={19} />
                ) : (
                  <FileIcon size={19} />
                )}
                <div>
                  {file.isDirectory ? (
                    <button
                      className="text-button"
                      onClick={() => setPath(file.path)}
                    >
                      {file.name}
                    </button>
                  ) : (
                    <span>{file.name}</span>
                  )}
                  <small>{file.path}</small>
                </div>
              </div>
              <span className="muted small">
                {file.isDirectory ? "文件夹" : bytes(file.size)}
              </span>
              {!file.isDirectory ? (
                <a
                  className="icon-button"
                  href={download(file.path)}
                  download
                  aria-label={`下载 ${file.name}`}
                >
                  <Download size={16} />
                </a>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<FolderOpen size={30} />}
          title={error ? "工作空间暂时无法读取" : "这里还没有文件"}
        >
          {error
            ? "恢复连接后刷新即可查看。"
            : "上传一份资料，或让助手在任务中生成文件。"}
        </EmptyState>
      )}
      {artifacts.length > 0 && (
        <section className="artifact-section">
          <div className="section-heading">
            <h2>任务交付物</h2>
            <span className="muted small">{artifacts.length} 份</span>
          </div>
          <div className="artifact-grid">
            {artifacts.map((a) => (
              <a
                key={a.id}
                className="artifact-card"
                href={download(a.path)}
                download
              >
                <FileIcon size={23} />
                <div>
                  <strong>{a.name}</strong>
                  <small>
                    {bytes(a.size)} · {formatTime(a.createdAt)}
                  </small>
                </div>
                <Download size={17} />
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
