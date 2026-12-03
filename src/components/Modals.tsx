import React, { useEffect, useState } from "react";
import {
  X,
  KeyRound,
  Plus,
  Trash2,
  Settings,
  Terminal,
  Download,
  Check,
  Copy,
  Languages,
  Sun,
  Moon,
  AlertTriangle,
  Loader2,
  Folder,
  Palette,
  Zap,
  Columns,
} from "lucide-react";
import { PROMPT_CREDENTIAL_ID, useRdpStore } from "../store/useRdpStore";
import { getTranslations, localizeSnippetName, type TranslationDict } from "../i18n/translations";
import {
  DEFAULT_SSH_FONT_FAMILY,
  DEFAULT_SSH_FONT_SIZE,
  SSH_BG_PRESETS,
  SSH_FONT_PRESETS,
  isLightHexColor,
  type AppLanguage,
  type AppTheme,
  type FolderEntry,
  type GlobalSettings,
  type HostEntry,
} from "../types/rdp";
import { ConfirmButton, useFocusTrap } from "./ui";

/* ---------------- Shared modal primitives ---------------- */

const MODAL_TITLE_ID = "modal-title";

/** Folder colours that stay legible on both themes (lowercase so selection compares cleanly). */
const FOLDER_SWATCHES = ["#3b82f6", "#22c55e", "#f59e0b", "#ef4444", "#a855f7", "#06b6d4", "#ec4899", "#94a3b8"];

const inputCls =
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 transition-colors focus:border-blue-500 focus:outline-none";
const btnPrimary =
  "flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
const btnSecondary =
  "shrink-0 whitespace-nowrap rounded-lg bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs text-slate-300 transition-colors";
const btnDangerText =
  "flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const btnDangerArmed =
  "flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-red-600 hover:bg-red-500 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors";
const segmentCls = (active: boolean, activeBg: string) =>
  `flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold transition-colors ${
    active ? `${activeBg} text-white` : "text-slate-400 hover:text-slate-200"
  }`;

const ModalHeader: React.FC<{
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  closeLabel: string;
  onClose: () => void;
}> = ({ title, subtitle, icon, closeLabel, onClose }) => (
  <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
    <div className="flex items-center gap-2 min-w-0">
      {icon}
      <div className="min-w-0">
        <h2 id={MODAL_TITLE_ID} className="text-[15px] font-semibold text-slate-100 truncate">
          {title}
        </h2>
        {subtitle && <p className="text-[11px] text-slate-400 font-mono truncate">{subtitle}</p>}
      </div>
    </div>
    <button
      type="button"
      onClick={onClose}
      aria-label={closeLabel}
      title={closeLabel}
      className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors shrink-0"
    >
      <X className="w-4 h-4" />
    </button>
  </div>
);

/** Label wrapping its control, so the label is programmatically associated. */
const Field: React.FC<{ label: React.ReactNode; className?: string; children: React.ReactNode }> = ({
  label,
  className = "",
  children,
}) => (
  <label className={`block ${className}`}>
    <span className="block text-slate-300 font-medium mb-1">{label}</span>
    {children}
  </label>
);

const FormError: React.FC<{ t: TranslationDict; error: string | null }> = ({ t, error }) =>
  error ? (
    <p role="alert" className="flex items-start gap-1.5 px-5 pb-3 text-xs text-red-300">
      <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
      <span className="break-words">
        {t.saveFailedPrefix}
        {error}
      </span>
    </p>
  ) : null;

/** Tracks an async save/delete so buttons can disable and failures surface instead of vanishing. */
function useAsyncAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const credentialLabel = (c: { name: string; domain: string; username: string }) =>
  `${c.name} (${c.domain && c.domain !== "." ? `${c.domain}\\` : ""}${c.username})`;

/* ---------------- Modal host ---------------- */

export const Modals: React.FC = () => {
  const {
    config,
    configPath,
    activeModal,
    setActiveModal,
    saveHost,
    removeHost,
    saveFolder,
    removeFolder,
    saveCredential,
    removeCredential,
    saveSnippet,
    removeSnippet,
    saveSettings,
    switchConfigPath,
  } = useRdpStore();

  const isOpen = Boolean(activeModal && config);
  const dialogRef = useFocusTrap<HTMLDivElement>(isOpen);

  if (!activeModal || !config) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={MODAL_TITLE_ID}
        className="w-full max-w-lg max-h-[calc(100vh-2rem)] overflow-y-auto rounded-xl border border-slate-800 bg-slate-925 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        {activeModal.type === "host" && (
          <HostModalContent
            initialHost={activeModal.host}
            defaultFolderId={activeModal.defaultFolderId}
            isDuplicate={activeModal.isDuplicate}
            onClose={() => setActiveModal(null)}
            onSave={saveHost}
            onDelete={removeHost}
          />
        )}

        {activeModal.type === "folder" && (
          <FolderModalContent
            initialFolder={activeModal.folder}
            defaultParentId={activeModal.defaultParentId}
            onClose={() => setActiveModal(null)}
            onSave={saveFolder}
            onDelete={removeFolder}
          />
        )}

        {activeModal.type === "credentials" && (
          <CredentialsModalContent
            onClose={() => setActiveModal(null)}
            onSave={saveCredential}
            onDelete={removeCredential}
          />
        )}

        {(activeModal.type === "settings" || activeModal.type === "snippets") && (
          <SettingsModalContent
            configPath={configPath}
            initialTab={activeModal.type === "snippets" ? "snippets" : "general"}
            onClose={() => setActiveModal(null)}
            onSave={saveSettings}
            onSwitchPath={switchConfigPath}
            onSaveSnippet={saveSnippet}
            onDeleteSnippet={removeSnippet}
          />
        )}

        {activeModal.type === "credentialPrompt" && (
          <CredentialPromptModalContent
            host={activeModal.host}
            openInSplit={activeModal.openInSplit}
            onClose={() => setActiveModal(null)}
          />
        )}

        {activeModal.type === "quickConnect" && (
          <QuickConnectModalContent
            initialAddress={activeModal.initialAddress}
            initialProtocol={activeModal.initialProtocol}
            onClose={() => setActiveModal(null)}
          />
        )}
      </div>
    </div>
  );
};

/* ---------------- Helper: Resolve Inherited Credential from Folder Tree ---------------- */
function resolveEffectiveFolderCredential(
  folders: FolderEntry[],
  credentials: { id: string; name: string; domain: string; username: string }[],
  startFolderId: string | null | undefined
) {
  if (!startFolderId) return null;
  let curr: string | null = startFolderId;
  let depth = 0;
  while (curr && depth < 25) {
    const folder = folders.find((f) => f.id === curr);
    if (!folder) break;
    if (folder.defaultCredentialId) {
      const cred = credentials.find((c) => c.id === folder.defaultCredentialId);
      if (cred) {
        return {
          cred,
          sourceFolderName: folder.name,
        };
      }
    }
    curr = folder.parentId || null;
    depth++;
  }
  return null;
}

/* ---------------- Helper: Indented Folder Options ---------------- */
function getIndentedFolderOptions(
  folders: FolderEntry[],
  excludeFolderId?: string
): { id: string; label: string }[] {
  const isDescendantOf = (candidateId: string, targetId: string): boolean => {
    let curr: string | null = candidateId;
    let depth = 0;
    while (curr && depth < 20) {
      if (curr === targetId) return true;
      const found = folders.find((f) => f.id === curr);
      curr = found?.parentId || null;
      depth++;
    }
    return false;
  };

  const result: { id: string; label: string }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    const children = folders.filter((f) => (f.parentId || null) === parentId);
    for (const child of children) {
      if (excludeFolderId && isDescendantOf(child.id, excludeFolderId)) {
        continue;
      }
      const prefix = depth > 0 ? `${"　".repeat(depth)}└ ` : "";
      result.push({ id: child.id, label: `${prefix}${child.name}` });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}

/* ---------------- Host CRUD Modal ---------------- */
const HostModalContent: React.FC<{
  initialHost?: HostEntry;
  defaultFolderId?: string;
  isDuplicate?: boolean;
  onClose: () => void;
  onSave: (h: HostEntry) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}> = ({ initialHost, defaultFolderId, isDuplicate = false, onClose, onSave, onDelete }) => {
  const { config } = useRdpStore();
  const t = getTranslations(config?.settings.language);
  const { busy, error, run } = useAsyncAction();
  const folders = config?.folders || [];
  const [name, setName] = useState(
    initialHost
      ? isDuplicate
        ? `${initialHost.name}-Copy`
        : initialHost.name
      : ""
  );
  const [protocol, setProtocol] = useState<"rdp" | "ssh" | "sftp">(
    initialHost?.protocol === "ssh"
      ? "ssh"
      : initialHost?.protocol === "sftp"
      ? "sftp"
      : "rdp"
  );
  const [host, setHost] = useState(initialHost?.host || "");
  const [port, setPort] = useState(
    initialHost?.port ||
      (initialHost?.protocol === "ssh" || initialHost?.protocol === "sftp"
        ? 22
        : 3389)
  );
  const [folderId, setFolderId] = useState(
    initialHost?.folderId || defaultFolderId || folders[0]?.id || ""
  );
  const [credentialId, setCredentialId] = useState(() => {
    const raw = initialHost?.credentialId;
    if (!raw || raw === "inherit") return "inherit";
    if (raw === PROMPT_CREDENTIAL_ID) return PROMPT_CREDENTIAL_ID;
    const exists = config?.credentials.some((c) => c.id === raw);
    return exists ? raw : "inherit";
  });

  const inheritedInfo = resolveEffectiveFolderCredential(
    folders,
    config?.credentials || [],
    folderId
  );
  const [sshKeyPath, setSshKeyPath] = useState(initialHost?.sshKeyPath || "");
  const [defaultUsername, setDefaultUsername] = useState(
    initialHost?.defaultUsername || ""
  );
  const [defaultDomain, setDefaultDomain] = useState(
    initialHost?.defaultDomain || ""
  );
  const [enableClipboard, setEnableClipboard] = useState(
    initialHost?.enableClipboard ?? config?.settings.enableClipboardByDefault ?? true
  );
  const [enableNla, setEnableNla] = useState(
    initialHost?.enableNla ?? true
  );
  const [notes, setNotes] = useState(initialHost?.notes || "");

  const hasValidFolder = folders.some((f) => f.id === folderId);

  const handleProtocolChange = (nextProto: "rdp" | "ssh" | "sftp") => {
    setProtocol(nextProto);
    if ((nextProto === "ssh" || nextProto === "sftp") && (port === 3389 || !port)) {
      setPort(22);
    } else if (nextProto === "rdp" && (port === 22 || !port)) {
      setPort(3389);
    }
  };

  const buildHostPayload = (overrideId?: string): HostEntry => ({
    id:
      overrideId ||
      (!isDuplicate && initialHost?.id) ||
      `host-${crypto.randomUUID().slice(0, 8)}`,
    folderId,
    name: name.trim(),
    protocol,
    host: host.trim(),
    port: Number(port) || (protocol === "rdp" ? 3389 : 22),
    credentialId,
    defaultUsername:
      credentialId === PROMPT_CREDENTIAL_ID ? defaultUsername.trim() : "",
    defaultDomain:
      credentialId === PROMPT_CREDENTIAL_ID && protocol === "rdp"
        ? defaultDomain.trim()
        : "",
    sshKeyPath: sshKeyPath.trim(),
    enableClipboard,
    enableNla,
    // Tags are no longer editable in the UI; keep whatever is already stored in the config.
    tags: initialHost?.tags ?? [],
    notes: notes.trim(),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !host.trim() || !hasValidFolder) return;
    void run(async () => {
      await onSave(buildHostPayload());
      onClose();
    });
  };

  const handleSaveAsNewCopy = () => {
    if (!name.trim() || !host.trim() || !hasValidFolder) return;
    const copyName =
      initialHost && name.trim() === initialHost.name
        ? `${name.trim()}-Copy`
        : name.trim();
    void run(async () => {
      await onSave({
        ...buildHostPayload(`host-${crypto.randomUUID().slice(0, 8)}`),
        name: copyName,
      });
      onClose();
    });
  };

  return (
    <form onSubmit={handleSubmit}>
      <ModalHeader
        title={
          isDuplicate
            ? t.modalDuplicateHostTitle
            : initialHost
            ? t.modalEditHostTitle
            : t.modalAddHostTitle
        }
        closeLabel={t.closeDialogBtn}
        onClose={onClose}
      />

      <div className="p-5 space-y-3.5 text-xs">
        {/* Protocol Segmented Switch */}
        <div>
          <span className="block text-slate-300 font-medium mb-1">{t.protocolLabel}</span>
          <div
            role="group"
            aria-label={t.protocolLabel}
            className="grid grid-cols-3 gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1"
          >
            <button
              type="button"
              aria-pressed={protocol === "rdp"}
              onClick={() => handleProtocolChange("rdp")}
              className={segmentCls(protocol === "rdp", "bg-blue-600")}
            >
              {t.protoRdpLabel}
            </button>
            <button
              type="button"
              aria-pressed={protocol === "ssh"}
              onClick={() => handleProtocolChange("ssh")}
              className={segmentCls(protocol === "ssh", "bg-blue-600")}
            >
              {t.protoSshLabel}
            </button>
            <button
              type="button"
              aria-pressed={protocol === "sftp"}
              onClick={() => handleProtocolChange("sftp")}
              className={segmentCls(protocol === "sftp", "bg-blue-600")}
            >
              {t.protoSftpLabel}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t.hostNameLabel}>
            <input
              type="text"
              required
              autoFocus={!initialHost}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={protocol === "ssh" ? "Prod-K8s-Master01" : "Prod-DB-01"}
              className={inputCls}
            />
          </Field>
          {folders.length > 0 ? (
            <Field label={t.hostFolderLabel}>
              <select
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className={inputCls}
              >
                {getIndentedFolderOptions(folders).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <div>
              <span className="block text-slate-300 font-medium mb-1">{t.hostFolderLabel}</span>
              <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
                {t.noFolderForHostHint}
              </p>
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Field label={t.hostAddressLabel} className="col-span-2">
            <input
              type="text"
              required
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="10.10.1.50"
              className={`${inputCls} font-mono`}
            />
          </Field>
          <Field label={t.portLabel}>
            <input
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className={`${inputCls} font-mono tabular-nums`}
            />
          </Field>
        </div>

        <Field label={t.credentialLabel}>
          <select
            value={credentialId}
            onChange={(e) => setCredentialId(e.target.value)}
            className={inputCls}
          >
            <option value="inherit">
              {t.inheritCredentialOption}
              {inheritedInfo
                ? ` → ${credentialLabel(inheritedInfo.cred)} @ ${inheritedInfo.sourceFolderName}`
                : ` — ${t.noParentCredentialSuffix}`}
            </option>
            <option value={PROMPT_CREDENTIAL_ID}>{t.promptCredentialOption}</option>
            {config?.credentials.map((c) => (
              <option key={c.id} value={c.id}>
                {credentialLabel(c)}
              </option>
            ))}
          </select>
          {credentialId === PROMPT_CREDENTIAL_ID && (
            <span className="block mt-1 text-[11px] leading-relaxed text-slate-400">{t.promptDesc}</span>
          )}
        </Field>

        {credentialId === PROMPT_CREDENTIAL_ID && (
          <div className={protocol === "rdp" ? "grid grid-cols-3 gap-3" : ""}>
            {protocol === "rdp" && (
              <Field label={t.defaultDomainLabel}>
                <input
                  type="text"
                  value={defaultDomain}
                  onChange={(e) => setDefaultDomain(e.target.value)}
                  placeholder="CORP"
                  className={inputCls}
                />
              </Field>
            )}
            <Field
              label={t.defaultUsernameLabel}
              className={protocol === "rdp" ? "col-span-2" : ""}
            >
              <input
                type="text"
                value={defaultUsername}
                onChange={(e) => setDefaultUsername(e.target.value)}
                placeholder={protocol === "rdp" ? "Administrator" : "root"}
                className={inputCls}
              />
            </Field>
          </div>
        )}

        {protocol === "ssh" || protocol === "sftp" ? (
          <Field label={t.sshKeyPathLabel}>
            <input
              type="text"
              value={sshKeyPath}
              onChange={(e) => setSshKeyPath(e.target.value)}
              placeholder={t.sshKeyPathPlaceholder}
              className={`${inputCls} font-mono`}
            />
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 cursor-pointer hover:border-slate-700 transition-colors">
              <input
                type="checkbox"
                checked={enableClipboard}
                onChange={(e) => setEnableClipboard(e.target.checked)}
              />
              <span className="text-slate-200">{t.enableClipboardLabel}</span>
            </label>

            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 cursor-pointer hover:border-slate-700 transition-colors">
              <input
                type="checkbox"
                checked={enableNla}
                onChange={(e) => setEnableNla(e.target.checked)}
              />
              <span className="text-slate-200">{t.enableNlaLabel}</span>
            </label>
          </div>
        )}

        <Field label={t.notesLabel}>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t.notesPlaceholder}
            className={inputCls}
          />
        </Field>
      </div>

      <FormError t={t} error={error} />

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-slate-800 bg-slate-950/50 px-5 py-3.5">
        {initialHost && !isDuplicate ? (
          <div className="flex items-center gap-2">
            <ConfirmButton
              confirmLabel={t.confirmDeleteBtn}
              className={btnDangerText}
              armedClassName={btnDangerArmed}
              disabled={busy}
              onConfirm={() =>
                run(async () => {
                  await onDelete(initialHost.id);
                  onClose();
                })
              }
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t.deleteHostBtn}
            </ConfirmButton>
            <button
              type="button"
              onClick={handleSaveAsNewCopy}
              disabled={busy || !hasValidFolder}
              title={t.saveAsNewHostTooltip}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 px-2.5 py-1.5 text-xs text-slate-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Copy className="w-3.5 h-3.5 text-slate-400" />
              {t.saveAsNewHostBtn}
            </button>
          </div>
        ) : (
          <div />
        )}
        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} className={btnSecondary}>
            {t.cancelBtn}
          </button>
          <button type="submit" disabled={busy || !hasValidFolder} className={btnPrimary}>
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {isDuplicate ? t.createDuplicateHostBtn : t.saveHostBtn}
          </button>
        </div>
      </div>
    </form>
  );
};

/* ---------------- Folder CRUD Modal ---------------- */
const FolderModalContent: React.FC<{
  initialFolder?: FolderEntry;
  defaultParentId?: string | null;
  onClose: () => void;
  onSave: (f: FolderEntry) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}> = ({ initialFolder, defaultParentId, onClose, onSave, onDelete }) => {
  const { config } = useRdpStore();
  const t = getTranslations(config?.settings.language);
  const { busy, error, run } = useAsyncAction();
  const [name, setName] = useState(initialFolder?.name || "");
  const [color, setColor] = useState(initialFolder?.color || "#3b82f6");
  const [parentId, setParentId] = useState<string>(
    initialFolder?.parentId ?? defaultParentId ?? ""
  );
  const [defaultCredentialId, setDefaultCredentialId] = useState(
    initialFolder?.defaultCredentialId || ""
  );

  const parentInheritedInfo = resolveEffectiveFolderCredential(
    config?.folders || [],
    config?.credentials || [],
    parentId || null
  );

  const parentOptions = getIndentedFolderOptions(
    config?.folders || [],
    initialFolder?.id
  );

  // Deleting a non-empty folder would orphan its hosts (they vanish from the tree), so block it.
  const folderHasContents =
    Boolean(initialFolder) &&
    Boolean(
      config?.hosts.some((h) => h.folderId === initialFolder?.id) ||
        config?.folders.some((f) => f.parentId === initialFolder?.id)
    );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    void run(async () => {
      await onSave({
        id: initialFolder?.id || `folder-${crypto.randomUUID().slice(0, 8)}`,
        name: name.trim(),
        parentId: parentId || null,
        defaultCredentialId: defaultCredentialId || null,
        color,
      });
      onClose();
    });
  };

  return (
    <form onSubmit={handleSubmit}>
      <ModalHeader
        title={initialFolder ? t.modalEditFolderTitle : t.modalAddFolderTitle}
        closeLabel={t.closeDialogBtn}
        onClose={onClose}
      />

      <div className="p-5 space-y-4 text-xs">
        <Field label={t.folderNameLabel}>
          <input
            type="text"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t.folderNamePlaceholder}
            className={inputCls}
          />
        </Field>

        {/* Curated swatches keep the tree consistent; the last chip still allows any custom colour. */}
        <div>
          <span className="block text-slate-300 font-medium mb-1.5">{t.folderColorLabel}</span>
          <div role="radiogroup" aria-label={t.folderColorLabel} className="flex flex-wrap items-center gap-2">
            {FOLDER_SWATCHES.map((swatch) => {
              const selected = color.toLowerCase() === swatch;
              return (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={swatch}
                  onClick={() => setColor(swatch)}
                  className={`flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
                    selected ? "border-slate-200 bg-slate-800" : "border-slate-800 hover:border-slate-600"
                  }`}
                >
                  <Folder className="w-4 h-4" style={{ color: swatch }} fill="currentColor" aria-hidden="true" />
                </button>
              );
            })}
            <label
              title={t.folderColorLabel}
              className={`relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border transition-colors ${
                FOLDER_SWATCHES.includes(color.toLowerCase())
                  ? "border-dashed border-slate-700 hover:border-slate-500"
                  : "border-slate-200 bg-slate-800"
              }`}
            >
              <Palette className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                aria-label={t.folderColorLabel}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </label>
          </div>
        </div>

        <Field label={t.parentFolderLabel}>
          <select
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            className={inputCls}
          >
            <option value="">{t.rootFolderOption}</option>
            {parentOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </Field>

        <Field label={t.folderDefaultCredLabel}>
          <select
            value={defaultCredentialId}
            onChange={(e) => setDefaultCredentialId(e.target.value)}
            className={inputCls}
          >
            <option value="">
              {t.noDefaultCredOption}
              {parentInheritedInfo
                ? ` → ${parentInheritedInfo.cred.name} @ ${parentInheritedInfo.sourceFolderName}`
                : ""}
            </option>
            {config?.credentials.map((c) => (
              <option key={c.id} value={c.id}>
                {credentialLabel(c)}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <FormError t={t} error={error} />

      <div className="border-t border-slate-800 bg-slate-950/50 px-5 py-3.5">
        <div className="flex items-center justify-between gap-3">
          {initialFolder ? (
            <ConfirmButton
              confirmLabel={t.confirmDeleteBtn}
              className={btnDangerText}
              armedClassName={btnDangerArmed}
              disabled={busy || folderHasContents}
              title={folderHasContents ? t.folderNotEmptyHint : undefined}
              onConfirm={() =>
                run(async () => {
                  await onDelete(initialFolder.id);
                  onClose();
                })
              }
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t.deleteFolderBtn}
            </ConfirmButton>
          ) : (
            <div />
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className={btnSecondary}>
              {t.cancelBtn}
            </button>
            <button type="submit" disabled={busy} className={btnPrimary}>
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t.saveFolderBtn}
            </button>
          </div>
        </div>
        {/* On its own line so it never squeezes the action buttons. */}
        {folderHasContents && (
          <p className="mt-2 text-[11px] leading-relaxed text-slate-400">{t.folderNotEmptyHint}</p>
        )}
      </div>
    </form>
  );
};

/* ---------------- Credentials Vault Modal ---------------- */
const CredentialsModalContent: React.FC<{
  onClose: () => void;
  onSave: (params: {
    id?: string;
    name: string;
    domain: string;
    username: string;
    plaintextPassword?: string;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}> = ({ onClose, onSave, onDelete }) => {
  const { config } = useRdpStore();
  const t = getTranslations(config?.settings.language);
  const { busy, error, run } = useAsyncAction();
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const resetForm = () => {
    setEditingId(undefined);
    setName("");
    setDomain("");
    setUsername("");
    setPassword("");
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !username.trim()) return;
    void run(async () => {
      await onSave({
        id: editingId,
        name: name.trim(),
        domain: domain.trim(),
        username: username.trim(),
        plaintextPassword: password || undefined,
      });
      resetForm();
    });
  };

  const credentials = config?.credentials || [];

  return (
    <div>
      <ModalHeader
        title={t.modalCredentialsTitle}
        icon={<KeyRound className="w-4 h-4 text-slate-400 shrink-0" />}
        closeLabel={t.closeDialogBtn}
        onClose={onClose}
      />

      <div className="p-5 space-y-4 text-xs">
        {credentials.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-800 px-3.5 py-4 text-center text-slate-500">
            {t.noCredentialsYet}
          </p>
        ) : (
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {credentials.map((cred) => (
              <div
                key={cred.id}
                className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 transition-colors ${
                  editingId === cred.id
                    ? "border-blue-500/50 bg-blue-600/10"
                    : "border-slate-800 bg-slate-950/70"
                }`}
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-100 truncate">{cred.name}</div>
                  <div className="text-slate-400 font-mono truncate">
                    {cred.domain ? `${cred.domain}\\` : ""}
                    {cred.username} · <span className="text-emerald-400">{t.encryptedBadge}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(cred.id);
                      setName(cred.name);
                      setDomain(cred.domain);
                      setUsername(cred.username);
                      setPassword("");
                    }}
                    className="rounded-md bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-slate-200 transition-colors"
                  >
                    {t.editBtn}
                  </button>
                  <ConfirmButton
                    confirmLabel={t.confirmDeleteBtn}
                    ariaLabel={`${t.deleteTooltip} ${cred.name}`}
                    title={`${t.deleteTooltip} ${cred.name}`}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-red-500/15 hover:text-red-300 transition-colors"
                    armedClassName="rounded-md bg-red-600 hover:bg-red-500 px-2 py-1 text-[11px] font-semibold text-white"
                    onConfirm={() =>
                      run(async () => {
                        await onDelete(cred.id);
                        if (editingId === cred.id) resetForm();
                      })
                    }
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </ConfirmButton>
                </div>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleSave} className="rounded-lg border border-slate-800 bg-slate-950/40 p-3.5 space-y-3">
          <div className="font-semibold text-slate-200">
            {editingId ? t.editCredHeader : t.addCredHeader}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.credNamePlaceholder}
              aria-label={t.credNamePlaceholder}
              className={inputCls}
            />
            <input
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder={t.credDomainPlaceholder}
              aria-label={t.credDomainPlaceholder}
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={t.credUsernamePlaceholder}
              aria-label={t.credUsernamePlaceholder}
              className={inputCls}
            />
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t.credPasswordPlaceholder}
              aria-label={t.credPasswordPlaceholder}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            {editingId && (
              <button type="button" onClick={resetForm} className={btnSecondary}>
                {t.cancelEditBtn}
              </button>
            )}
            <button type="submit" disabled={busy} className={btnPrimary}>
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : editingId ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              {editingId ? t.updateCredBtn : t.saveCredBtn}
            </button>
          </div>
        </form>
      </div>
      <FormError t={t} error={error} />
    </div>
  );
};

/* ---------------- Quick Snippets Modal ---------------- */
/* ---------------- Snippets Section (Embedded inside Settings Modal) ---------------- */
const SnippetsTabSection: React.FC<{
  onSave: (s: { id: string; name: string; command: string; description: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}> = ({ onSave, onDelete }) => {
  const { config } = useRdpStore();
  const t = getTranslations(config?.settings.language);
  const { busy, error, run } = useAsyncAction();
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [description, setDescription] = useState("");

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !command.trim()) return;
    void run(async () => {
      await onSave({
        id: `snip-${crypto.randomUUID().slice(0, 8)}`,
        name: name.trim(),
        command: command.endsWith("\n") ? command : `${command}\n`,
        description: description.trim(),
      });
      setName("");
      setCommand("");
      setDescription("");
    });
  };

  const snippets = config?.snippets || [];

  return (
    <div className="space-y-4 text-xs">
      {snippets.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-800 px-3.5 py-4 text-center text-slate-500">
          {t.noSnippetsYet}
        </p>
      ) : (
        <div className="space-y-1.5 max-h-52 overflow-y-auto">
          {snippets.map((s) => {
            const displayName = localizeSnippetName(s, config?.settings.language);
            return (
              <div
                key={s.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-100 truncate">{displayName}</div>
                  <div className="font-mono text-slate-400 truncate">{s.command.trim()}</div>
                </div>
                <ConfirmButton
                  confirmLabel={t.confirmDeleteBtn}
                  ariaLabel={`${t.deleteTooltip} ${displayName}`}
                  title={`${t.deleteTooltip} ${displayName}`}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-red-500/15 hover:text-red-300 transition-colors shrink-0"
                  armedClassName="rounded-md bg-red-600 hover:bg-red-500 px-2 py-1 text-[11px] font-semibold text-white shrink-0"
                  onConfirm={() => run(() => onDelete(s.id))}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </ConfirmButton>
              </div>
            );
          })}
        </div>
      )}

      <form onSubmit={handleAdd} className="rounded-lg border border-slate-800 bg-slate-950/40 p-3.5 space-y-2.5">
        <div className="font-semibold text-slate-200">{t.addSnippetHeader}</div>
        <input
          type="text"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t.snippetNamePlaceholder}
          aria-label={t.snippetNamePlaceholder}
          className={inputCls}
        />
        <input
          type="text"
          required
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder={t.snippetCommandPlaceholder}
          aria-label={t.snippetCommandPlaceholder}
          className={`${inputCls} font-mono`}
        />
        <div className="flex justify-end">
          <button type="submit" disabled={busy} className={btnPrimary}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            {t.addSnippetBtn}
          </button>
        </div>
      </form>
      <FormError t={t} error={error} />
    </div>
  );
};

/* ---------------- Global Settings Modal (3 Tabs: General | SSH Terminal | Snippets) ---------------- */
type SettingsTabId = "general" | "ssh" | "snippets";

const SettingsModalContent: React.FC<{
  configPath: string;
  initialTab?: SettingsTabId;
  onClose: () => void;
  onSave: (s: GlobalSettings) => Promise<void>;
  onSwitchPath: (p: string) => Promise<void>;
  onSaveSnippet: (s: { id: string; name: string; command: string; description: string }) => Promise<void>;
  onDeleteSnippet: (id: string) => Promise<void>;
}> = ({
  configPath,
  initialTab = "general",
  onClose,
  onSave,
  onSwitchPath,
  onSaveSnippet,
  onDeleteSnippet,
}) => {
  const { config, setLanguage: applyStoreLanguage, setTheme: applyStoreTheme } = useRdpStore();
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [language, setLanguage] = useState<AppLanguage>(
    config?.settings.language === "en" ? "en" : "zh-TW"
  );
  const [theme, setTheme] = useState<AppTheme>(
    config?.settings.theme === "light" ? "light" : "dark"
  );
  const t = getTranslations(language);
  const { busy, error, run } = useAsyncAction();
  const [idleLockMinutes] = useState(
    config?.settings.idleLockMinutes ?? 15
  );
  const [sftpDownloadPath, setSftpDownloadPath] = useState(
    config?.settings.sftpDownloadPath ?? "D:\\RDP_Share"
  );
  const [healthCheckIntervalSeconds] = useState(
    config?.settings.healthCheckIntervalSeconds ?? 30
  );
  const [portablePath, setPortablePath] = useState(configPath);
  const [sshFontFamily, setSshFontFamily] = useState(
    config?.settings.sshFontFamily || DEFAULT_SSH_FONT_FAMILY
  );
  const [sshFontSize, setSshFontSize] = useState(
    config?.settings.sshFontSize || DEFAULT_SSH_FONT_SIZE
  );
  const [sshBackgroundColor, setSshBackgroundColor] = useState(
    config?.settings.sshBackgroundColor?.trim() || ""
  );
  const [savedNotice, setSavedNotice] = useState(false);

  const previewBg =
    sshBackgroundColor.trim() || (theme === "light" ? "#ffffff" : "#060911");
  const previewIsLight = sshBackgroundColor.trim()
    ? isLightHexColor(previewBg)
    : theme === "light";

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    void run(async () => {
      await onSave({
        ...config.settings,
        idleLockMinutes: Math.max(1, Number(idleLockMinutes)),
        sftpDownloadPath: sftpDownloadPath.trim(),
        healthCheckIntervalSeconds: Math.max(5, Number(healthCheckIntervalSeconds)),
        language,
        theme,
        sshFontFamily: sshFontFamily.trim() || DEFAULT_SSH_FONT_FAMILY,
        sshFontSize: Math.min(28, Math.max(9, Number(sshFontSize) || DEFAULT_SSH_FONT_SIZE)),
        sshBackgroundColor: sshBackgroundColor.trim() || undefined,
      });
      if (portablePath.trim() && portablePath.trim() !== configPath) {
        await onSwitchPath(portablePath.trim());
      }
      setSavedNotice(true);
      setTimeout(() => {
        setSavedNotice(false);
        onClose();
      }, 600);
    });
  };

  return (
    <div>
      <ModalHeader
        title={t.modalSettingsTitle}
        icon={<Settings className="w-4 h-4 text-slate-400 shrink-0" />}
        closeLabel={t.closeDialogBtn}
        onClose={onClose}
      />

      {/* Settings Sub-Navigation Tabs: General | SSH Terminal | Snippets */}
      <div
        role="tablist"
        className="flex items-center gap-1 border-b border-slate-800 bg-slate-950/60 px-5 pt-2.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "general"}
          onClick={() => setActiveTab("general")}
          className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
            activeTab === "general"
              ? "border-blue-500 text-blue-400"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Settings className="w-3.5 h-3.5" />
          <span>{t.settingsTabGeneral}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "ssh"}
          onClick={() => setActiveTab("ssh")}
          className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
            activeTab === "ssh"
              ? "border-blue-500 text-blue-400"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Terminal className="w-3.5 h-3.5" />
          <span>{t.settingsTabSsh}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "snippets"}
          onClick={() => setActiveTab("snippets")}
          className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
            activeTab === "snippets"
              ? "border-blue-500 text-blue-400"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Copy className="w-3.5 h-3.5" />
          <span>{t.settingsTabSnippets}</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400 tabular-nums">
            {config?.snippets.length || 0}
          </span>
        </button>
      </div>

      {activeTab === "snippets" ? (
        <>
          <div className="p-5">
            <SnippetsTabSection
              onSave={onSaveSnippet}
              onDelete={onDeleteSnippet}
            />
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/50 px-5 py-3.5">
            <button type="button" onClick={onClose} className={btnSecondary}>
              {t.closeBtn}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={handleSaveSettings}>
          <div className="p-5 space-y-4 text-xs">
            {activeTab === "general" && (
              <>
                {/* Language & Theme Selectors */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="flex items-center gap-1.5 text-slate-300 font-medium mb-1">
                      <Languages className="w-3.5 h-3.5 text-slate-400" />
                      {t.languageSettingLabel}
                    </span>
                    <div
                      role="group"
                      aria-label={t.languageSettingLabel}
                      className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={language === "zh-TW"}
                        onClick={() => {
                          setLanguage("zh-TW");
                          applyStoreLanguage("zh-TW");
                        }}
                        className={segmentCls(language === "zh-TW", "bg-blue-600")}
                      >
                        繁體中文
                      </button>
                      <button
                        type="button"
                        aria-pressed={language === "en"}
                        onClick={() => {
                          setLanguage("en");
                          applyStoreLanguage("en");
                        }}
                        className={segmentCls(language === "en", "bg-blue-600")}
                      >
                        English
                      </button>
                    </div>
                  </div>

                  <div>
                    <span className="flex items-center gap-1.5 text-slate-300 font-medium mb-1">
                      {theme === "light" ? (
                        <Sun className="w-3.5 h-3.5 text-slate-400" />
                      ) : (
                        <Moon className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      {t.themeSettingLabel}
                    </span>
                    <div
                      role="group"
                      aria-label={t.themeSettingLabel}
                      className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={theme === "dark"}
                        onClick={() => {
                          setTheme("dark");
                          applyStoreTheme("dark");
                        }}
                        className={segmentCls(theme === "dark", "bg-blue-600")}
                      >
                        <Moon className="w-3.5 h-3.5" />
                        {t.themeDarkShort}
                      </button>
                      <button
                        type="button"
                        aria-pressed={theme === "light"}
                        onClick={() => {
                          setTheme("light");
                          applyStoreTheme("light");
                        }}
                        className={segmentCls(theme === "light", "bg-blue-600")}
                      >
                        <Sun className="w-3.5 h-3.5" />
                        {t.themeLightShort}
                      </button>
                    </div>
                  </div>
                </div>

                <Field
                  label={
                    <span className="flex items-center gap-1.5">
                      <Download className="w-3.5 h-3.5 text-slate-400" />
                      {t.sftpDownloadSettingLabel}
                    </span>
                  }
                >
                  <input
                    type="text"
                    value={sftpDownloadPath}
                    onChange={(e) => setSftpDownloadPath(e.target.value)}
                    placeholder="D:\RDP_Share"
                    className={`${inputCls} font-mono`}
                  />
                  <span className="block mt-1 text-[11px] text-slate-400">
                    {t.sftpDownloadSettingDesc}
                  </span>
                </Field>

                <Field label={t.portablePathSettingLabel}>
                  <input
                    type="text"
                    value={portablePath}
                    onChange={(e) => setPortablePath(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                  <span className="block mt-1 text-[11px] text-slate-400">
                    {t.portablePathSettingDesc}
                  </span>
                </Field>
              </>
            )}

            {activeTab === "ssh" && (
              <>
                {/* SSH Terminal Font Family & Font Size */}
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <Field
                      label={
                        <span className="flex items-center gap-1.5">
                          <Terminal className="w-3.5 h-3.5 text-slate-400" />
                          {t.sshFontFamilyLabel}
                        </span>
                      }
                    >
                      <select
                        value={
                          SSH_FONT_PRESETS.some((p) => p.value === sshFontFamily)
                            ? sshFontFamily
                            : SSH_FONT_PRESETS[0].value
                        }
                        onChange={(e) => setSshFontFamily(e.target.value)}
                        className={`${inputCls} font-mono`}
                      >
                        {SSH_FONT_PRESETS.map((preset) => (
                          <option key={preset.label} value={preset.value}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>

                  <div>
                    <Field label={t.sshFontSizeLabel}>
                      <input
                        type="number"
                        min={9}
                        max={28}
                        value={sshFontSize}
                        onChange={(e) => setSshFontSize(Number(e.target.value))}
                        className={`${inputCls} font-mono tabular-nums`}
                      />
                    </Field>
                  </div>
                </div>

                {/* SSH Terminal Background Color */}
                <Field
                  label={
                    <span className="flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 text-slate-400" />
                      {t.sshBgColorLabel}
                    </span>
                  }
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {SSH_BG_PRESETS.map((preset) => {
                      const isSelected =
                        preset.value.toLowerCase() ===
                        sshBackgroundColor.toLowerCase();
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => setSshBackgroundColor(preset.value)}
                          className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                            isSelected
                              ? "border-blue-500 bg-blue-600/20 text-slate-100 font-medium"
                              : "border-slate-800 bg-slate-950 hover:bg-slate-900 text-slate-300"
                          }`}
                        >
                          <span
                            className="h-3 w-3 rounded-full border border-slate-600 shrink-0"
                            style={{
                              backgroundColor:
                                preset.value === ""
                                  ? theme === "light"
                                    ? "#ffffff"
                                    : "#060911"
                                  : preset.preview,
                            }}
                          />
                          <span>
                            {preset.value === ""
                              ? t.sshBgDefaultLabel
                              : preset.label}
                          </span>
                        </button>
                      );
                    })}

                    <label
                      title={t.sshBgColorTooltip}
                      className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 hover:bg-slate-900 px-2 py-1 text-[11px] font-mono text-slate-300 cursor-pointer"
                    >
                      <input
                        type="color"
                        value={previewBg}
                        onChange={(e) => setSshBackgroundColor(e.target.value)}
                        className="h-3.5 w-3.5 rounded border-0 bg-transparent cursor-pointer p-0"
                      />
                      <span>{previewBg}</span>
                    </label>
                  </div>
                </Field>

                {/* Live Terminal Style Preview Box */}
                <div>
                  <span className="block text-slate-300 font-medium mb-1">
                    {t.sshPreviewLabel}
                  </span>
                  <div
                    className="rounded-lg border border-slate-800 p-3 shadow-inner transition-colors"
                    style={{
                      backgroundColor: previewBg,
                      fontFamily: sshFontFamily,
                      fontSize: `${Math.min(28, Math.max(9, Number(sshFontSize) || 13))}px`,
                      lineHeight: 1.35,
                      color: previewIsLight ? "#0f172a" : "#e2e8f0",
                    }}
                  >
                    <div>
                      <span
                        style={{
                          color: previewIsLight ? "#059669" : "#34d399",
                          fontWeight: 600,
                        }}
                      >
                        root@prod-server
                      </span>
                      <span>:</span>
                      <span
                        style={{
                          color: previewIsLight ? "#2563eb" : "#60a5fa",
                          fontWeight: 600,
                        }}
                      >
                        /var/www/app
                      </span>
                      <span># systemctl status nginx</span>
                    </div>
                    <div style={{ opacity: 0.85 }}>
                      ● nginx.service - A high performance web server
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          <FormError t={t} error={error} />

          <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/50 px-5 py-3.5">
            <button type="button" onClick={onClose} className={btnSecondary}>
              {t.cancelBtn}
            </button>
            <button type="submit" disabled={busy} className={btnPrimary}>
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                savedNotice && <Check className="w-3.5 h-3.5" />
              )}
              {t.saveSettingsBtn}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

/* ---------------- Connect-time Login Prompt ("Ask at connect time") ---------------- */
const CredentialPromptModalContent: React.FC<{
  host: HostEntry;
  openInSplit: boolean;
  onClose: () => void;
}> = ({ host, openInSplit, onClose }) => {
  const { config, submitPromptedCredential } = useRdpStore();
  const t = getTranslations(config?.settings.language);
  const { busy, error, run } = useAsyncAction();
  const isRdp = (host.protocol ?? "rdp") === "rdp";
  const usesSshKey = !isRdp && Boolean(host.sshKeyPath?.trim());
  const isSavedHost = !host.id.startsWith("adhoc-");
  const hasInitialUsername = Boolean(host.defaultUsername?.trim());
  const [domain, setDomain] = useState(host.defaultDomain || "");
  const [username, setUsername] = useState(host.defaultUsername || "");
  const [password, setPassword] = useState("");
  const [rememberUsername, setRememberUsername] = useState<boolean>(isSavedHost);

  // SSH/SFTP always need a username; RDP can also skip to the Windows logon screen.
  const canConnect = username.trim().length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConnect) return;
    void run(() =>
      submitPromptedCredential(
        host,
        { domain, username, password },
        openInSplit,
        isSavedHost ? rememberUsername : undefined
      )
    );
  };

  return (
    <form onSubmit={handleSubmit} autoComplete="off">
      <ModalHeader
        title={`${t.promptTitle} — ${host.name}`}
        subtitle={`${host.host}:${host.port}`}
        icon={<KeyRound className="w-4 h-4 text-slate-400 shrink-0" />}
        closeLabel={t.closeDialogBtn}
        onClose={onClose}
      />

      <div className="p-5 space-y-3.5 text-xs">
        <p className="text-[11px] leading-relaxed text-slate-400">{t.promptDesc}</p>

        {isRdp && (
          <Field label={t.promptDomainLabel}>
            <input
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="CORP"
              className={inputCls}
            />
          </Field>
        )}

        <Field label={t.promptUsernameLabel}>
          <input
            type="text"
            required
            autoFocus={!hasInitialUsername}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={isRdp ? "Administrator" : "root"}
            className={inputCls}
          />
        </Field>

        <Field label={usesSshKey ? t.promptKeyPassphraseLabel : t.promptPasswordLabel}>
          <input
            type="password"
            autoComplete="new-password"
            autoFocus={hasInitialUsername}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputCls}
          />
        </Field>

        {isSavedHost && (
          <label className="flex items-center gap-2 pt-0.5 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={rememberUsername}
              onChange={(e) => setRememberUsername(e.target.checked)}
              className="rounded text-blue-600"
            />
            <span>{t.rememberUsernameCheckbox}</span>
          </label>
        )}
      </div>

      <FormError t={t} error={error} />

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-slate-800 bg-slate-950/50 px-5 py-3.5">
        {isRdp ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => submitPromptedCredential(host, null, openInSplit))}
            className="rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors disabled:opacity-50"
          >
            {t.promptSkipToLogonBtn}
          </button>
        ) : (
          <div />
        )}
        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} className={btnSecondary}>
            {t.cancelBtn}
          </button>
          <button type="submit" disabled={busy || !canConnect} className={btnPrimary}>
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t.promptConnectBtn}
          </button>
        </div>
      </div>
    </form>
  );
};

/** Parses smart target input like `ssh://root@10.0.0.1:2222` or `CORP\admin@192.0.2.10:3389` */
function parseQuickTargetInput(raw: string): {
  protocol?: "rdp" | "ssh" | "sftp";
  domain?: string;
  username?: string;
  host: string;
  port?: number;
} {
  let text = raw.trim();
  let protocol: "rdp" | "ssh" | "sftp" | undefined;

  const protoMatch = text.match(/^(rdp|ssh|sftp):\/\//i);
  if (protoMatch) {
    protocol = protoMatch[1].toLowerCase() as "rdp" | "ssh" | "sftp";
    text = text.slice(protoMatch[0].length);
  }

  let domain: string | undefined;
  let username: string | undefined;

  const atIdx = text.lastIndexOf("@");
  if (atIdx > 0) {
    const userPart = text.slice(0, atIdx).trim();
    text = text.slice(atIdx + 1).trim();
    const slashIdx = userPart.indexOf("\\");
    if (slashIdx >= 0) {
      domain = userPart.slice(0, slashIdx).trim();
      username = userPart.slice(slashIdx + 1).trim();
    } else {
      username = userPart;
    }
  }

  let host = text;
  let port: number | undefined;

  const colonIdx = text.lastIndexOf(":");
  if (colonIdx > 0 && !text.endsWith("]")) {
    const maybePort = Number(text.slice(colonIdx + 1));
    if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
      host = text.slice(0, colonIdx).trim();
      port = maybePort;
    }
  }

  return { protocol, domain, username, host, port };
}

/* ---------------- Quick Connect (Ad-hoc Ephemeral Session) Modal ---------------- */
const QuickConnectModalContent: React.FC<{
  initialAddress?: string;
  initialProtocol?: "rdp" | "ssh" | "sftp";
  onClose: () => void;
}> = ({ initialAddress = "", initialProtocol, onClose }) => {
  const { config, startQuickConnect } = useRdpStore();
  const t = getTranslations(config?.settings.language);
  const { busy, error, run } = useAsyncAction();
  const credentials = config?.credentials || [];

  const parsedInitial = parseQuickTargetInput(initialAddress);
  const [protocol, setProtocol] = useState<"rdp" | "ssh" | "sftp">(
    parsedInitial.protocol || initialProtocol || "rdp"
  );
  const [targetInput, setTargetInput] = useState(parsedInitial.host || initialAddress);
  const [port, setPort] = useState<number>(
    parsedInitial.port ||
      ((parsedInitial.protocol || initialProtocol) === "ssh" ||
      (parsedInitial.protocol || initialProtocol) === "sftp"
        ? 22
        : 3389)
  );
  const [credentialMode, setCredentialMode] = useState<"inline" | "vault" | "skip">("inline");
  const [vaultCredentialId, setVaultCredentialId] = useState<string>(
    credentials[0]?.id || ""
  );
  const [domain, setDomain] = useState(parsedInitial.domain || "");
  const [username, setUsername] = useState(parsedInitial.username || "");
  const [password, setPassword] = useState("");
  const [sshKeyPath, setSshKeyPath] = useState("");
  const [enableNla, setEnableNla] = useState(true);
  const [enableClipboard, setEnableClipboard] = useState(
    config?.settings.enableClipboardByDefault ?? true
  );

  const handleProtocolChange = (nextProto: "rdp" | "ssh" | "sftp") => {
    setProtocol(nextProto);
    if ((nextProto === "ssh" || nextProto === "sftp") && (port === 3389 || !port)) {
      setPort(22);
    } else if (nextProto === "rdp" && (port === 22 || !port)) {
      setPort(3389);
    }
    if (nextProto !== "rdp" && credentialMode === "skip") {
      setCredentialMode("inline");
    }
  };

  const handleTargetInputChange = (val: string) => {
    setTargetInput(val);
    const parsed = parseQuickTargetInput(val);
    if (parsed.protocol && parsed.protocol !== protocol) {
      handleProtocolChange(parsed.protocol);
    }
    if (parsed.port) {
      setPort(parsed.port);
    }
    if (parsed.username && !username) {
      setUsername(parsed.username);
    }
    if (parsed.domain && !domain) {
      setDomain(parsed.domain);
    }
  };

  const launchConnection = (openInSplit: boolean) => {
    const parsed = parseQuickTargetInput(targetInput);
    const finalHost = parsed.host.trim();
    if (!finalHost) return;
    const finalPort = parsed.port || Number(port) || (protocol === "rdp" ? 3389 : 22);
    const finalUser = username.trim() || parsed.username || "";
    const finalDomain = domain.trim() || parsed.domain || "";

    // For RDP, if inline mode was selected but username was left blank, treat as skip-to-logon screen
    const effectiveMode =
      protocol === "rdp" && credentialMode === "inline" && !finalUser
        ? "skip"
        : credentialMode;

    void run(() =>
      startQuickConnect({
        protocol,
        host: finalHost,
        port: finalPort,
        credentialMode: effectiveMode,
        vaultCredentialId,
        domain: finalDomain,
        username: finalUser,
        password,
        sshKeyPath,
        enableNla,
        enableClipboard,
        openInSplit,
      })
    );
  };

  const isRdp = protocol === "rdp";
  const parsedCurrent = parseQuickTargetInput(targetInput);
  const hasHost = parsedCurrent.host.trim().length > 0;
  const needsInlineUser =
    !isRdp && credentialMode === "inline" && !(username.trim() || parsedCurrent.username);
  const canSubmit = hasHost && !needsInlineUser;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) launchConnection(false);
      }}
      autoComplete="off"
    >
      <ModalHeader
        title={t.quickConnectModalTitle}
        icon={<Zap className="w-4 h-4 text-amber-400 shrink-0" />}
        closeLabel={t.closeDialogBtn}
        onClose={onClose}
      />

      <div className="p-5 space-y-3.5 text-xs">
        <p className="text-[11px] leading-relaxed text-slate-400">
          {t.quickConnectModalDesc}
        </p>

        {/* Protocol Segmented Switch */}
        <div>
          <span className="block text-slate-300 font-medium mb-1">{t.protocolLabel}</span>
          <div
            role="group"
            aria-label={t.protocolLabel}
            className="grid grid-cols-3 gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1"
          >
            <button
              type="button"
              aria-pressed={protocol === "rdp"}
              onClick={() => handleProtocolChange("rdp")}
              className={segmentCls(protocol === "rdp", "bg-blue-600")}
            >
              {t.protoRdpLabel}
            </button>
            <button
              type="button"
              aria-pressed={protocol === "ssh"}
              onClick={() => handleProtocolChange("ssh")}
              className={segmentCls(protocol === "ssh", "bg-blue-600")}
            >
              {t.protoSshLabel}
            </button>
            <button
              type="button"
              aria-pressed={protocol === "sftp"}
              onClick={() => handleProtocolChange("sftp")}
              className={segmentCls(protocol === "sftp", "bg-blue-600")}
            >
              {t.protoSftpLabel}
            </button>
          </div>
        </div>

        {/* Target Address & Port */}
        <div className="grid grid-cols-3 gap-3">
          <Field label={t.quickConnectTargetLabel} className="col-span-2">
            <input
              type="text"
              required
              autoFocus
              value={targetInput}
              onChange={(e) => handleTargetInputChange(e.target.value)}
              placeholder={t.quickConnectTargetPlaceholder}
              className={`${inputCls} font-mono`}
            />
          </Field>
          <Field label={t.portLabel}>
            <input
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className={`${inputCls} font-mono tabular-nums`}
            />
          </Field>
        </div>

        {/* Authentication Mode Switcher */}
        <div>
          <span className="block text-slate-300 font-medium mb-1">
            {t.quickConnectAuthModeLabel}
          </span>
          <div
            role="group"
            aria-label={t.quickConnectAuthModeLabel}
            className={`grid gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1 ${
              isRdp
                ? credentials.length > 0
                  ? "grid-cols-3"
                  : "grid-cols-2"
                : credentials.length > 0
                ? "grid-cols-2"
                : "grid-cols-1"
            }`}
          >
            <button
              type="button"
              aria-pressed={credentialMode === "inline"}
              onClick={() => setCredentialMode("inline")}
              className={segmentCls(credentialMode === "inline", "bg-blue-600")}
            >
              {t.quickConnectAuthInline}
            </button>
            {credentials.length > 0 && (
              <button
                type="button"
                aria-pressed={credentialMode === "vault"}
                onClick={() => setCredentialMode("vault")}
                className={segmentCls(credentialMode === "vault", "bg-blue-600")}
              >
                {t.quickConnectAuthVault}
              </button>
            )}
            {isRdp && (
              <button
                type="button"
                aria-pressed={credentialMode === "skip"}
                onClick={() => setCredentialMode("skip")}
                className={segmentCls(credentialMode === "skip", "bg-blue-600")}
              >
                {t.quickConnectAuthSkip}
              </button>
            )}
          </div>
        </div>

        {credentialMode === "inline" && (
          <div className="space-y-3 rounded-lg border border-slate-800/80 bg-slate-950/40 p-3">
            <div className={`grid gap-2.5 ${isRdp ? "grid-cols-3" : "grid-cols-2"}`}>
              {isRdp && (
                <Field label={t.promptDomainLabel}>
                  <input
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="CORP"
                    className={inputCls}
                  />
                </Field>
              )}
              <Field label={isRdp ? t.promptUsernameLabel : `${t.promptUsernameLabel} *`}>
                <input
                  type="text"
                  required={!isRdp}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={isRdp ? t.quickConnectRdpUserPlaceholder : "root"}
                  className={inputCls}
                />
              </Field>
              <Field label={t.promptPasswordLabel}>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className={inputCls}
                />
              </Field>
            </div>

            {!isRdp && (
              <Field label={t.sshKeyPathLabel}>
                <input
                  type="text"
                  value={sshKeyPath}
                  onChange={(e) => setSshKeyPath(e.target.value)}
                  placeholder={t.sshKeyPathPlaceholder}
                  className={`${inputCls} font-mono`}
                />
              </Field>
            )}
          </div>
        )}

        {credentialMode === "vault" && credentials.length > 0 && (
          <Field label={t.credentialLabel}>
            <select
              value={vaultCredentialId}
              onChange={(e) => setVaultCredentialId(e.target.value)}
              className={inputCls}
            >
              {credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {credentialLabel(c)}
                </option>
              ))}
            </select>
          </Field>
        )}

        {isRdp && (
          <div className="grid grid-cols-2 gap-3 pt-0.5">
            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={enableClipboard}
                onChange={(e) => setEnableClipboard(e.target.checked)}
                className="rounded text-blue-600"
              />
              <span className="text-slate-200">{t.enableClipboardLabel}</span>
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={enableNla}
                onChange={(e) => setEnableNla(e.target.checked)}
                className="rounded text-blue-600"
              />
              <span className="text-slate-200">{t.enableNlaLabel}</span>
            </label>
          </div>
        )}
      </div>

      <FormError t={t} error={error} />

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/50 px-5 py-3.5">
        <button
          type="button"
          disabled={busy || !canSubmit}
          onClick={() => launchConnection(true)}
          className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 px-3 py-2 text-xs text-slate-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Columns className="w-3.5 h-3.5 text-slate-400" />
          {t.quickConnectSplitBtn}
        </button>

        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} className={btnSecondary}>
            {t.cancelBtn}
          </button>
          <button type="submit" disabled={busy || !canSubmit} className={btnPrimary}>
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Zap className="w-3.5 h-3.5" />
            )}
            {t.promptConnectBtn}
          </button>
        </div>
      </div>
    </form>
  );
};
