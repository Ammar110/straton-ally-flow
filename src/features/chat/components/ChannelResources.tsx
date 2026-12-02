import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ClipboardList,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Folder,
  Link2,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  Workflow,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";

/** One confirmation in the app's own dialog, for the destructive buttons here. */
function confirmDelete(title: string, description: string, run: () => void) {
  void confirmDialog({ title, description, confirmLabel: "Delete", destructive: true }).then((ok) => {
    if (ok) run();
  });
}
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { RichText, formatBytes } from "../format";
import { useFileLink } from "../api";
import {
  useChannelTabs,
  useChannelResourceChanges,
  useCreateChannelTab,
  useDeleteChannelTab,
  useUpdateChannelTab,
  useChannelFiles,
  useSharedLinks,
  useChannelListItems,
  useCreateListItem,
  useUpdateListItem,
  useDeleteListItem,
  useRunChannelWorkflow,
  useFolderFiles,
  useAddFolderFile,
  useRemoveFolderFile,
  type ChannelTab,
  type ChannelTabKind,
  type ChannelListItem,
  type WorkflowAction,
  type WorkflowTrigger,
} from "../channel-resources";
import type { DirectoryPerson } from "../types";
import { LinkPreviewCard } from "./LinkPreviewCard";
import { ChatFilePreview } from "./ChatFilePreview";

const icons = {
  canvas: FileText,
  link: Link2,
  folder: Folder,
  list: ClipboardList,
  workflow: Workflow,
};
const kindNames = {
  canvas: "Canvas",
  link: "Link",
  folder: "Folder",
  list: "List",
  workflow: "Workflow",
};
const kindDescriptions = {
  canvas: "Shared notes and plans",
  link: "Keep a useful website close",
  folder: "Organize links and files",
  list: "Track work with your team",
  workflow: "Automate a channel action",
};
type View = "messages" | "files" | string;

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong";
}
function isWebUrl(value: string) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function ChannelResourceBar({
  channelId,
  active,
  onActiveChange,
  canEdit,
}: {
  channelId: string;
  active: View;
  onActiveChange: (view: View) => void;
  canEdit: boolean;
}) {
  const {
    data: tabs = [],
    isLoading,
    isError,
    error,
  } = useChannelTabs(channelId);
  const [creating, setCreating] = useState<ChannelTabKind | "template" | null>(
    null,
  );
  const [customizing, setCustomizing] = useState(false);
  useChannelResourceChanges(channelId);
  const visible = useMemo(
    () => tabs.filter((tab) => !tab.hidden && !tab.parent_id),
    [tabs],
  );

  useEffect(() => {
    if (
      !isLoading &&
      active !== "messages" &&
      active !== "files" &&
      !visible.some((tab) => tab.id === active)
    )
      onActiveChange("messages");
  }, [active, isLoading, visible, onActiveChange]);

  return (
    <>
      <div
        className="flex h-10 shrink-0 items-stretch gap-2 border-b border-border pl-2 pr-4"
      >
        <div className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none]" role="tablist" aria-label="Conversation tabs">
          <TabButton
            selected={active === "messages"}
            onClick={() => onActiveChange("messages")}
            icon={MessageCircle}
          >
            Messages
          </TabButton>
          <TabButton
            selected={active === "files"}
            onClick={() => onActiveChange("files")}
            icon={Folder}
          >
            Files & links
          </TabButton>
          {visible.map((tab) => (
            <TabButton
              key={tab.id}
              selected={active === tab.id}
              onClick={() => onActiveChange(tab.id)}
              icon={icons[tab.kind]}
            >
              {tab.title}
            </TabButton>
          ))}
        </div>
        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="my-1.5 flex shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Add tab"
              >
                <Plus className="h-4 w-4" />
                <span className="hidden sm:inline">Add tab</span>
                <ChevronDown className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64 p-1.5">
              {(["canvas", "link", "folder"] as const).map((kind) => (
                <DropdownMenuItem key={kind} aria-label={kindNames[kind]} className="gap-2.5 rounded-md px-2.5 py-2" onSelect={() => setCreating(kind)}>
                  {(() => {
                    const Icon = icons[kind];
                    return <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Icon className="h-4 w-4" /></span>;
                  })()}
                  <span className="flex flex-col"><span className="text-[13px] font-medium">{kindNames[kind]}</span><span className="text-[11px] text-muted-foreground">{kindDescriptions[kind]}</span></span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem aria-label="Customize tabs" className="gap-2.5 rounded-md px-2.5 py-2" onSelect={() => setCustomizing(true)}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Settings2 className="h-4 w-4" /></span>
                <span className="flex flex-col"><span className="text-[13px] font-medium">Customize tabs</span><span className="text-[11px] text-muted-foreground">Reorder or hide resources</span></span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <p className="px-2.5 py-1.5 text-[12px] font-medium text-muted-foreground">
                More tools
              </p>
              <DropdownMenuItem aria-label="List" className="gap-2.5 rounded-md px-2.5 py-2" onSelect={() => setCreating("list")}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><ClipboardList className="h-4 w-4" /></span>
                <span className="flex flex-col"><span className="text-[13px] font-medium">List</span><span className="text-[11px] text-muted-foreground">{kindDescriptions.list}</span></span>
              </DropdownMenuItem>
              <DropdownMenuItem aria-label="Workflow" className="gap-2.5 rounded-md px-2.5 py-2" onSelect={() => setCreating("workflow")}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><Workflow className="h-4 w-4" /></span>
                <span className="flex flex-col"><span className="text-[13px] font-medium">Workflow</span><span className="text-[11px] text-muted-foreground">{kindDescriptions.workflow}</span></span>
              </DropdownMenuItem>
              <DropdownMenuItem aria-label="Templates" className="gap-2.5 rounded-md px-2.5 py-2" onSelect={() => setCreating("template")}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><Sparkles className="h-4 w-4" /></span>
                <span className="flex flex-col"><span className="text-[13px] font-medium">Templates</span><span className="text-[11px] text-muted-foreground">Start with a ready-made setup</span></span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {isError ? (
          <span className="self-center text-xs text-destructive" role="alert">
            Tabs unavailable: {errorText(error)}
          </span>
        ) : null}
      </div>
      <ResourceEditorDialog
        channelId={channelId}
        tabs={tabs}
        kind={creating}
        onClose={() => setCreating(null)}
        onCreated={onActiveChange}
      />
      <CustomizeTabsDialog
        tabs={tabs}
        open={customizing}
        onClose={() => setCustomizing(false)}
      />
    </>
  );
}

function TabButton({
  selected,
  onClick,
  icon: Icon,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  icon: typeof Folder;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        "relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-primary"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {children}
    </button>
  );
}

export function ChannelResourceView({
  channelId,
  active,
  canEdit,
  byId,
  members,
}: {
  channelId: string;
  active: View;
  canEdit: boolean;
  byId: Map<string, DirectoryPerson>;
  members: string[];
}) {
  const { data: tabs = [] } = useChannelTabs(channelId);
  if (active === "messages") return null;
  if (active === "files")
    return <FilesAndLinks channelId={channelId} tabs={tabs} />;
  const tab = tabs.find((candidate) => candidate.id === active);
  if (!tab)
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        Choose a tab to get started.
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6 flex items-start gap-3 border-b border-border pb-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-primary/15 bg-primary/10 text-primary">
            {(() => {
              const Icon = icons[tab.kind];
              return <Icon className="h-5 w-5" />;
            })()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-medium text-muted-foreground">
              {kindNames[tab.kind]}
            </p>
            <h3 className="truncate text-[20px] font-semibold tracking-tight">
              {tab.title}
            </h3>
          </div>
          {canEdit ? <TabActions tab={tab} tabs={tabs} /> : null}
        </div>
        {tab.kind === "canvas" ? (
          <CanvasView tab={tab} canEdit={canEdit} byId={byId} />
        ) : null}
        {tab.kind === "link" ? <LinkView tab={tab} /> : null}
        {tab.kind === "folder" ? (
          <FolderView tab={tab} tabs={tabs} canEdit={canEdit} />
        ) : null}
        {tab.kind === "list" ? (
          <ListView tab={tab} canEdit={canEdit} byId={byId} members={members} />
        ) : null}
        {tab.kind === "workflow" ? (
          <WorkflowView tab={tab} tabs={tabs} canEdit={canEdit} />
        ) : null}
      </div>
    </div>
  );
}

function ResourceEditorDialog({
  channelId,
  tabs,
  kind,
  onClose,
  onCreated,
  editing,
  parentId,
}: {
  channelId: string;
  tabs: ChannelTab[];
  kind: ChannelTabKind | "template" | null;
  onClose: () => void;
  onCreated?: (id: string) => void;
  editing?: ChannelTab;
  parentId?: string;
}) {
  const create = useCreateChannelTab();
  const update = useUpdateChannelTab();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [trigger, setTrigger] = useState<WorkflowTrigger>("manual");
  const [keyword, setKeyword] = useState("");
  const [action, setAction] = useState<WorkflowAction>("message");
  const [body, setBody] = useState("");
  const [target, setTarget] = useState("");
  const [folder, setFolder] = useState("");
  const [template, setTemplate] = useState("project");
  useEffect(() => {
    setTitle(editing?.title ?? "");
    setUrl(editing?.url ?? "");
    setTrigger(editing?.workflow_trigger ?? "manual");
    setKeyword(editing?.workflow_keyword ?? "");
    setAction(editing?.workflow_action ?? "message");
    setBody(editing?.workflow_body ?? "");
    setTarget(editing?.workflow_target_tab_id ?? "");
    setFolder(editing?.parent_id ?? parentId ?? "");
  }, [editing, kind, parentId]);
  const availableLists = tabs.filter((tab) => tab.kind === "list");
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!kind) return;
    try {
      if (kind === "template") {
        let firstId = "";
        if (template === "project") {
          const canvas = await create.mutateAsync({
            channel_id: channelId,
            kind: "canvas",
            title: "Project brief",
            position: tabs.length,
            content:
              "# Project brief\n\n## Goal\n\n## Milestones\n\n## Decisions",
          });
          firstId = canvas.id;
          await create.mutateAsync({
            channel_id: channelId,
            kind: "list",
            title: "Project tasks",
            position: tabs.length + 1,
          });
        } else if (template === "bugs") {
          const list = await create.mutateAsync({
            channel_id: channelId,
            kind: "list",
            title: "Bug triage",
            position: tabs.length,
          });
          firstId = list.id;
          await create.mutateAsync({
            channel_id: channelId,
            kind: "workflow",
            title: "Capture bug reports",
            position: tabs.length + 1,
            workflow_trigger: "keyword",
            workflow_keyword: "bug:",
            workflow_action: "list_item",
            workflow_target_tab_id: list.id,
            workflow_body: "{{input}}",
          });
        } else {
          const canvas = await create.mutateAsync({
            channel_id: channelId,
            kind: "canvas",
            title: "Meeting notes",
            position: tabs.length,
            content:
              "# Meeting notes\n\n## Agenda\n\n## Decisions\n\n## Action items",
          });
          firstId = canvas.id;
          await create.mutateAsync({
            channel_id: channelId,
            kind: "list",
            title: "Action items",
            position: tabs.length + 1,
          });
        }
        if (firstId) onCreated?.(firstId);
        toast.success("Template added to channel");
      } else {
        if (!title.trim()) throw new Error("Enter a title");
        if (kind === "link" && !isWebUrl(url))
          throw new Error("Enter a valid http or https link");
        if (kind === "workflow") {
          if (trigger === "keyword" && !keyword.trim())
            throw new Error("Enter a trigger keyword");
          if (action === "list_item" && !target)
            throw new Error("Choose a target list");
          if (!body.trim()) throw new Error("Enter a message or item name");
        }
        const patch = {
          title: title.trim(),
          ...(kind === "link"
            ? { url: url.trim(), parent_id: folder || null }
            : {}),
          ...(kind === "workflow"
            ? {
                workflow_trigger: trigger,
                workflow_keyword: trigger === "keyword" ? keyword.trim() : null,
                workflow_action: action,
                workflow_body: body.trim(),
                workflow_target_tab_id: action === "list_item" ? target : null,
              }
            : {}),
        };
        const saved = editing
          ? await update.mutateAsync({ tab: editing, patch })
          : await create.mutateAsync({
              channel_id: channelId,
              kind,
              position: tabs.length,
              ...patch,
            });
        if (!folder) onCreated?.(saved.id);
        toast.success(editing ? "Tab updated" : `${kindNames[kind]} added`);
      }
      onClose();
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <Dialog
      open={Boolean(kind)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editing
              ? "Edit"
              : kind === "template"
                ? "Start from a template"
                : `Add ${kind ? kindNames[kind].toLowerCase() : "tab"}`}
          </DialogTitle>
          <DialogDescription>
            {kind === "template"
              ? "Add ready-made resources to this channel."
              : "Everyone in this conversation can access this resource."}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="space-y-4"
        >
          {kind === "template" ? (
            <div className="grid gap-2">
              {[
                ["project", "Project tracker", "A project brief and task list"],
                [
                  "bugs",
                  "Bug intake",
                  "A triage list with a bug: keyword workflow",
                ],
                ["meeting", "Meeting notes", "A notes canvas and action list"],
              ].map(([value, name, description]) => (
                <button
                  type="button"
                  key={value}
                  onClick={() => setTemplate(value)}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors hover:bg-muted/50",
                    template === value
                      ? "border-primary bg-primary/5"
                      : "border-border",
                  )}
                >
                  <span className="block text-sm font-semibold">{name}</span>
                  <span className="text-xs text-muted-foreground">
                    {description}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <>
              <label className="block space-y-1.5 text-xs font-medium">
                Name
                <Input
                  autoFocus
                  maxLength={120}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={
                    kind === "link"
                      ? "Display name"
                      : `${kindNames[kind ?? "canvas"]} name`
                  }
                />
              </label>
              {kind === "link" ? (
                <label className="block space-y-1.5 text-xs font-medium">
                  URL
                  <Input
                    type="url"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    placeholder="https://example.com"
                  />
                </label>
              ) : null}
              {kind === "link" ? (
                <label className="block space-y-1.5 text-xs font-medium">
                  Folder
                  <select
                    value={folder}
                    onChange={(event) => setFolder(event.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="">Show as a tab</option>
                    {tabs
                      .filter((tab) => tab.kind === "folder")
                      .map((tab) => (
                        <option key={tab.id} value={tab.id}>
                          {tab.title}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
              {kind === "workflow" ? (
                <>
                  <label className="block space-y-1.5 text-xs font-medium">
                    Start when
                    <select
                      className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={trigger}
                      onChange={(event) =>
                        setTrigger(event.target.value as WorkflowTrigger)
                      }
                    >
                      <option value="manual">Someone runs it</option>
                      <option value="keyword">
                        A message contains a keyword
                      </option>
                    </select>
                  </label>
                  {trigger === "keyword" ? (
                    <label className="block space-y-1.5 text-xs font-medium">
                      Keyword
                      <Input
                        value={keyword}
                        maxLength={80}
                        onChange={(event) => setKeyword(event.target.value)}
                        placeholder="bug:"
                      />
                    </label>
                  ) : null}
                  <label className="block space-y-1.5 text-xs font-medium">
                    Then
                    <select
                      className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={action}
                      onChange={(event) =>
                        setAction(event.target.value as WorkflowAction)
                      }
                    >
                      <option value="message">Post a channel message</option>
                      <option value="list_item">Add a list item</option>
                    </select>
                  </label>
                  {action === "list_item" ? (
                    <label className="block space-y-1.5 text-xs font-medium">
                      List
                      <select
                        className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                        value={target}
                        onChange={(event) => setTarget(event.target.value)}
                      >
                        <option value="">Choose a list</option>
                        {availableLists.map((tab) => (
                          <option key={tab.id} value={tab.id}>
                            {tab.title}
                          </option>
                        ))}
                      </select>
                      {availableLists.length === 0 ? (
                        <span className="text-muted-foreground">
                          Add a list tab first.
                        </span>
                      ) : null}
                    </label>
                  ) : null}
                  <label className="block space-y-1.5 text-xs font-medium">
                    {action === "message" ? "Message" : "Item name"}
                    <Textarea
                      value={body}
                      maxLength={action === "message" ? 6000 : 480}
                      onChange={(event) => setBody(event.target.value)}
                      placeholder={
                        action === "message"
                          ? "Thanks for sharing: {{input}}"
                          : "{{input}}"
                      }
                      rows={3}
                    />
                    <span className="text-muted-foreground">
                      Use {"{{input}}"} for the message text or manual input.
                    </span>
                  </label>
                </>
              ) : null}
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={create.isPending || update.isPending}
            >
              {editing
                ? "Save changes"
                : kind === "template"
                  ? "Add template"
                  : "Add tab"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CustomizeTabsDialog({
  tabs,
  open,
  onClose,
}: {
  tabs: ChannelTab[];
  open: boolean;
  onClose: () => void;
}) {
  const update = useUpdateChannelTab();
  const remove = useDeleteChannelTab();
  const [editing, setEditing] = useState<ChannelTab | null>(null);
  const ordered = tabs
    .filter((tab) => !tab.parent_id)
    .sort(
      (a, b) =>
        a.position - b.position || a.created_at.localeCompare(b.created_at),
    );
  const move = async (tab: ChannelTab, direction: -1 | 1) => {
    const index = ordered.findIndex((candidate) => candidate.id === tab.id);
    const neighbor = ordered[index + direction];
    if (!neighbor) return;
    try {
      const next = [...ordered];
      [next[index], next[index + direction]] = [
        next[index + direction],
        next[index],
      ];
      for (let i = 0; i < next.length; i++) {
        if (next[i].position !== i)
          await update.mutateAsync({ tab: next[i], patch: { position: i } });
      }
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <>
      <Dialog
        open={open && !editing}
        onOpenChange={(value) => {
          if (!value) onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Customize tabs</DialogTitle>
            <DialogDescription>
              Reorder, hide, rename, or remove channel resources.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[55vh] space-y-1 overflow-y-auto">
            <div className="flex items-center gap-2 rounded-md px-2 py-2 text-sm">
              <MessageCircle className="h-4 w-4" />
              Messages
              <span className="ml-auto text-xs text-muted-foreground">
                Always shown
              </span>
            </div>
            <div className="flex items-center gap-2 rounded-md px-2 py-2 text-sm">
              <Folder className="h-4 w-4" />
              Files & links
              <span className="ml-auto text-xs text-muted-foreground">
                Always shown
              </span>
            </div>
            {ordered.map((tab, index) => {
              const Icon = icons[tab.kind];
              return (
                <div
                  key={tab.id}
                  className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-sm"
                >
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      tab.hidden && "text-muted-foreground",
                    )}
                  >
                    {tab.title}
                  </span>
                  <button
                    type="button"
                    title="Move up"
                    aria-label={`Move ${tab.title} up`}
                    disabled={index === 0}
                    onClick={() => void move(tab, -1)}
                    className="rounded p-1 hover:bg-muted disabled:opacity-30"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    title="Move down"
                    aria-label={`Move ${tab.title} down`}
                    disabled={index === ordered.length - 1}
                    onClick={() => void move(tab, 1)}
                    className="rounded p-1 hover:bg-muted disabled:opacity-30"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    title={tab.hidden ? "Show tab" : "Hide tab"}
                    aria-label={`${tab.hidden ? "Show" : "Hide"} ${tab.title}`}
                    onClick={() =>
                      update.mutate(
                        { tab, patch: { hidden: !tab.hidden } },
                        { onError: (error) => toast.error(errorText(error)) },
                      )
                    }
                    className="rounded p-1 hover:bg-muted"
                  >
                    {tab.hidden ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    title="Edit tab"
                    aria-label={`Edit ${tab.title}`}
                    onClick={() => setEditing(tab)}
                    className="rounded p-1 hover:bg-muted"
                  >
                    <Settings2 className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    title="Delete tab"
                    aria-label={`Delete ${tab.title}`}
                    onClick={() =>
                      confirmDelete(`Delete ${tab.title}?`, 'The tab and everything in it is removed for everyone in this channel.', () =>
                        remove.mutate(tab, { onError: (error) => toast.error(errorText(error)) }),
                      )}
                    className="rounded p-1 text-destructive hover:bg-destructive/10"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
      {editing ? (
        <ResourceEditorDialog
          channelId={editing.channel_id}
          tabs={tabs}
          kind={editing.kind}
          editing={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function TabActions({ tab, tabs }: { tab: ChannelTab; tabs: ChannelTab[] }) {
  const [editing, setEditing] = useState(false);
  const remove = useDeleteChannelTab();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" variant="ghost" aria-label="Tab options">
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            Edit tab
          </DropdownMenuItem>
          <DropdownMenuItem
            className="text-destructive"
            onSelect={() =>
              confirmDelete(`Delete ${tab.title}?`, 'The tab and everything in it is removed for everyone in this channel.', () =>
                remove.mutate(tab, { onError: (error) => toast.error(errorText(error)) }),
              )}
          >
            Delete tab
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ResourceEditorDialog
        channelId={tab.channel_id}
        tabs={tabs}
        kind={editing ? tab.kind : null}
        editing={tab}
        onClose={() => setEditing(false)}
      />
    </>
  );
}

function CanvasView({
  tab,
  canEdit,
  byId,
}: {
  tab: ChannelTab;
  canEdit: boolean;
  byId: Map<string, DirectoryPerson>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(tab.content);
  const update = useUpdateChannelTab();
  useEffect(() => {
    if (!editing) setDraft(tab.content);
  }, [tab.content, editing]);
  const save = async () => {
    try {
      await update.mutateAsync({ tab, patch: { content: draft } });
      setEditing(false);
      toast.success("Canvas saved");
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <div className="rounded-xl border border-border bg-card p-5 sm:p-8">
      <div className="mb-5 flex items-center justify-between border-b border-border pb-4">
        <p className="text-xs text-muted-foreground">
          Shared channel document · Updated{" "}
          {new Date(tab.updated_at).toLocaleString()}
        </p>
        {canEdit ? (
          editing ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDraft(tab.content);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => void save()}
                disabled={update.isPending}
              >
                Save
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing(true)}
            >
              Edit canvas
            </Button>
          )
        ) : null}
      </div>
      {editing ? (
        <>
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={100000}
            rows={18}
            className="min-h-[400px] resize-y font-mono text-sm"
            aria-label="Canvas content"
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Use headings (#), lists (-), bold (**), links, and quotes (&gt;).
          </p>
        </>
      ) : tab.content.trim() ? (
        <div className="prose prose-sm max-w-none dark:prose-invert">
          <RichText body={tab.content} byId={byId} />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary"><FileText className="h-6 w-6" /></span>
          <div><p className="text-sm font-semibold text-foreground">Start this canvas</p><p className="mt-1 text-xs text-muted-foreground">Keep notes, decisions, and plans close to the conversation.</p></div>
          {canEdit ? <Button size="sm" onClick={() => setEditing(true)}><Pencil className="mr-1.5 h-3.5 w-3.5" />Start writing</Button> : null}
        </div>
      )}
    </div>
  );
}

function LinkView({ tab }: { tab: ChannelTab }) {
  const { session } = useAuth();
  const url = tab.url && isWebUrl(tab.url) ? tab.url : null;
  return (
    <div className="rounded-xl border border-border bg-card p-6">
      <p className="mb-2 text-[12px] font-medium text-muted-foreground">
        Saved link
      </p>
      <p className="mb-5 break-all text-sm text-muted-foreground">{url ?? "This link is unavailable."}</p>
      {url ? <LinkPreviewCard url={url} token={session?.access_token} /> : null}
      {url ? <Button asChild className="mt-5">
        <a href={url} target="_blank" rel="noreferrer noopener">
          Open link <ExternalLink className="ml-2 h-4 w-4" />
        </a>
      </Button> : null}
    </div>
  );
}

function FolderView({
  tab,
  tabs,
  canEdit,
}: {
  tab: ChannelTab;
  tabs: ChannelTab[];
  canEdit: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [choosingFile, setChoosingFile] = useState(false);
  const children = tabs.filter((child) => child.parent_id === tab.id);
  const folderFiles = useFolderFiles(tab.id);
  const files = useChannelFiles(tab.channel_id);
  const addFile = useAddFolderFile();
  const removeFile = useRemoveFolderFile();
  const remove = useDeleteChannelTab();
  const availableFiles =
    files.data?.pages
      .flat()
      .filter(
        (file) =>
          !folderFiles.data?.some((saved) => saved.attachment_id === file.id),
      ) ?? [];
  const count = children.length + (folderFiles.data?.length ?? 0);
  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {count} {count === 1 ? "resource" : "resources"} in this folder
        </p>
        {canEdit ? (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setChoosingFile(true)}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Add file
            </Button>
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus className="mr-1.5 h-4 w-4" />
              Add link
            </Button>
          </div>
        ) : null}
      </div>
      {count ? (
        <div className="divide-y divide-border">
          {children.map((child) => (
            <div key={child.id} className="flex items-center gap-3 py-3">
              <Link2 className="h-4 w-4 shrink-0 text-primary" />
              <a
                href={child.url ?? "#"}
                target="_blank"
                rel="noreferrer noopener"
                className="min-w-0 flex-1 truncate text-sm font-medium hover:text-primary hover:underline"
              >
                {child.title}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {child.url}
                </span>
              </a>
              {canEdit ? (
                <button
                  type="button"
                  aria-label={`Remove ${child.title}`}
                  onClick={() =>
                    confirmDelete(`Remove ${child.title}?`, 'It is taken out of this tab for everyone in the channel.', () =>
                      remove.mutate(child, { onError: (error) => toast.error(errorText(error)) }),
                    )}
                  className="rounded p-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          ))}
          {folderFiles.data?.map((saved) => (
            <div key={saved.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <FileCard
                  file={saved.message_attachments}
                  channelId={tab.channel_id}
                />
              </div>
              {canEdit ? (
                <button
                  type="button"
                  aria-label={`Remove ${saved.message_attachments.file_name}`}
                  onClick={() =>
                    removeFile.mutate(saved, {
                      onError: (error) => toast.error(errorText(error)),
                    })
                  }
                  className="rounded p-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="py-14 text-center text-sm text-muted-foreground">
          Keep useful files and links together here.
        </p>
      )}
      <ResourceEditorDialog
        channelId={tab.channel_id}
        tabs={tabs}
        kind={adding ? "link" : null}
        parentId={tab.id}
        onClose={() => setAdding(false)}
      />
      <Dialog open={choosingFile} onOpenChange={setChoosingFile}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a file to {tab.title}</DialogTitle>
            <DialogDescription>
              Choose a file already shared in this conversation.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {availableFiles.map((file) => (
              <button
                key={file.id}
                type="button"
                disabled={addFile.isPending}
                onClick={async () => {
                  try {
                    await addFile.mutateAsync({
                      channel_id: tab.channel_id,
                      folder_id: tab.id,
                      attachment_id: file.id,
                    });
                    setChoosingFile(false);
                  } catch (error) {
                    toast.error(errorText(error));
                  }
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
              >
                <FileText className="h-4 w-4 text-primary" />
                <span className="min-w-0 flex-1 truncate">
                  {file.file_name}
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatBytes(file.size_bytes)}
                </span>
              </button>
            ))}
            {!files.isLoading && availableFiles.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No additional files found. Share a file in messages first.
              </p>
            ) : null}
            {files.hasNextPage ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void files.fetchNextPage()}
                disabled={files.isFetchingNextPage}
              >
                Load more files
              </Button>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FilesAndLinks({
  channelId,
  tabs,
}: {
  channelId: string;
  tabs: ChannelTab[];
}) {
  const files = useChannelFiles(channelId);
  const links = useSharedLinks(channelId);
  const [filter, setFilter] = useState<"all" | "files" | "links">("all");
  const saved = tabs.filter((tab) => tab.kind === "link" && tab.url);
  const fileRows = files.data?.pages.flat() ?? [];
  const linkRows = links.data?.pages.flatMap((page) => page.links) ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6">
          <p className="text-[12px] font-medium text-muted-foreground">
            Conversation library
          </p>
          <h3 className="text-xl font-semibold">Files & links</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Attachments and links shared in this conversation.
          </p>
        </div>
        <div className="mb-5 flex gap-1 border-b border-border">
          {(["all", "files", "links"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={cn(
                "border-b-2 px-3 py-2 text-xs font-medium capitalize",
                filter === value
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {value}
            </button>
          ))}
        </div>
        {filter === "all" || filter === "files" ? (
          <section className="mb-8">
            <h4 className="mb-3 text-sm font-semibold">
              Files{" "}
              <span className="font-normal text-muted-foreground">
                {fileRows.length}
                {files.hasNextPage ? "+" : ""}
              </span>
            </h4>
            {files.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {errorText(files.error)}
              </p>
            ) : files.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading files…</p>
            ) : fileRows.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {fileRows.map((file) => (
                  <FileCard key={file.id} file={file} channelId={channelId} />
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-border p-7 text-center text-sm text-muted-foreground">
                Files shared in messages will appear here.
              </p>
            )}
            {files.hasNextPage ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={files.isFetchingNextPage}
                onClick={() => void files.fetchNextPage()}
              >
                Load more files
              </Button>
            ) : null}
          </section>
        ) : null}
        {filter === "all" || filter === "links" ? (
          <section>
            <h4 className="mb-3 text-sm font-semibold">
              Links{" "}
              <span className="font-normal text-muted-foreground">
                {saved.length + linkRows.length}
                {links.hasNextPage ? "+" : ""}
              </span>
            </h4>
            {links.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {errorText(links.error)}
              </p>
            ) : links.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading links…</p>
            ) : saved.length || linkRows.length ? (
              <div className="divide-y divide-border rounded-lg border border-border bg-card">
                {saved.map((tab) => (
                  <a
                    key={tab.id}
                    href={tab.url ?? "#"}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40"
                  >
                    <Link2 className="h-4 w-4 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {tab.title}
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        {tab.url}
                      </span>
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      Saved
                    </span>
                  </a>
                ))}
                {linkRows.map((link, index) => (
                  <div
                    key={`${link.messageId}-${index}`}
                    className="flex items-center gap-3 px-4 py-3"
                  >
                    <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="min-w-0 flex-1 truncate text-sm hover:text-primary hover:underline"
                    >
                      {link.url}
                    </a>
                    <Link
                      to={`/chat/${channelId}#m-${link.messageId}`}
                      className="text-xs text-muted-foreground hover:text-primary"
                    >
                      Message
                    </Link>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-border p-7 text-center text-sm text-muted-foreground">
                Links shared in messages or added as tabs will appear here.
              </p>
            )}
            {links.hasNextPage ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={links.isFetchingNextPage}
                onClick={() => void links.fetchNextPage()}
              >
                Load more links
              </Button>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}

function FileCard({
  file,
  channelId,
}: {
  file: {
    storage_path: string;
    file_name: string;
    mime_type: string | null;
    size_bytes: number | null;
    message_id: string;
  };
  channelId: string;
}) {
  const { data: link, isSuccess, isError: failed } = useFileLink(file.storage_path);
  const [previewOpen, setPreviewOpen] = useState(false);
  const url = link?.url;
  const isError = failed || (isSuccess && !link);
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-card p-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <FileText className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={() => setPreviewOpen(true)} className="block max-w-full truncate text-left text-sm font-medium hover:text-primary hover:underline">{file.file_name}</button>
        <span className="text-xs text-muted-foreground">
          {isError ? 'File unavailable' : url ? formatBytes(file.size_bytes) : 'Preparing download…'}
        </span>
      </div>
      <Link
        to={`/chat/${channelId}#m-${file.message_id}`}
        className="text-xs text-muted-foreground hover:text-primary"
      >
        Message
      </Link>
      {previewOpen ? <ChatFilePreview file={file} onClose={() => setPreviewOpen(false)} /> : null}
    </div>
  );
}

function ListView({
  tab,
  canEdit,
  byId,
  members,
}: {
  tab: ChannelTab;
  canEdit: boolean;
  byId: Map<string, DirectoryPerson>;
  members: string[];
}) {
  const {
    data: items = [],
    isLoading,
    isError,
    error,
  } = useChannelListItems(tab.id);
  const create = useCreateListItem();
  const [title, setTitle] = useState("");
  const [filter, setFilter] = useState<"all" | "open" | "done">("all");
  const shown = useMemo(
    () =>
      items.filter(
        (item) =>
          filter === "all" ||
          (filter === "done" ? item.status === "done" : item.status !== "done"),
      ),
    [items, filter],
  );
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    try {
      await create.mutateAsync({
        channel_id: tab.channel_id,
        tab_id: tab.id,
        title: title.trim(),
      });
      setTitle("");
      setFilter("all");
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <div className="rounded-xl border border-border bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
        <span className="text-sm text-muted-foreground">
          {items.filter((item) => item.status !== "done").length} open ·{" "}
          {items.length} total
        </span>
        <div className="flex gap-1">
          {(["all", "open", "done"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium capitalize",
                filter === value
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              {value}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[670px] text-left text-sm">
          <thead className="border-b border-border bg-muted/30 text-[12px] text-muted-foreground">
            <tr>
              <th className="w-12 px-4 py-3">Done</th>
              <th className="px-3 py-3">Item</th>
              <th className="w-36 px-3 py-3">Status</th>
              <th className="w-32 px-3 py-3">Assignee</th>
              <th className="w-32 px-3 py-3">Due</th>
              <th className="w-24 px-3 py-3">Priority</th>
              <th className="w-10 px-2 py-3" />
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <ListRow
                key={item.id}
                item={item}
                canEdit={canEdit}
                byId={byId}
                members={members}
              />
            ))}
          </tbody>
        </table>
      </div>
      {isError ? (
        <p role="alert" className="p-5 text-sm text-destructive">
          {errorText(error)}
        </p>
      ) : isLoading ? (
        <p className="p-5 text-sm text-muted-foreground">Loading items…</p>
      ) : shown.length === 0 ? (
        <p className="p-8 text-center text-sm text-muted-foreground">
          No items here yet.
        </p>
      ) : null}
      {canEdit ? (
        <form
          onSubmit={(event) => void add(event)}
          className="flex gap-2 border-t border-border p-4"
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={500}
            placeholder="Add an item…"
            aria-label="New list item"
          />
          <Button type="submit" disabled={!title.trim() || create.isPending}>
            <Plus className="mr-1 h-4 w-4" />
            Add
          </Button>
        </form>
      ) : null}
    </div>
  );
}

function ListRow({
  item,
  canEdit,
  byId,
  members,
}: {
  item: ChannelListItem;
  canEdit: boolean;
  byId: Map<string, DirectoryPerson>;
  members: string[];
}) {
  const update = useUpdateListItem();
  const remove = useDeleteListItem();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(item.description);
  useEffect(() => {
    if (!editing) { setTitle(item.title); setDescription(item.description); }
  }, [editing, item.title, item.description]);
  const patch = (value: Partial<ChannelListItem>) =>
    update.mutate(
      { item, patch: value },
      { onError: (error) => toast.error(errorText(error)) },
    );
  const saveDetail = async () => {
    if (!title.trim()) return toast.error("Enter an item name");
    try {
      await update.mutateAsync({
        item,
        patch: { title: title.trim(), description },
      });
      setEditing(false);
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <>
      <tr className="border-b border-border/70 hover:bg-muted/20">
        <td className="px-4 py-3">
          <button
            type="button"
            disabled={!canEdit}
            aria-label={
              item.status === "done" ? "Mark incomplete" : "Mark complete"
            }
            onClick={() =>
              patch({ status: item.status === "done" ? "todo" : "done" })
            }
            className={cn(
              "flex h-5 w-5 items-center justify-center rounded border",
              item.status === "done"
                ? "border-primary bg-primary text-primary-foreground"
                : "border-muted-foreground/40",
            )}
          >
            {item.status === "done" ? <Check className="h-3.5 w-3.5" /> : null}
          </button>
        </td>
        <td className="px-3 py-3">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className={cn(
              "max-w-[300px] truncate text-left font-medium hover:text-primary",
              item.status === "done" && "text-muted-foreground line-through",
            )}
          >
            {item.title}
          </button>
          {item.description ? (
            <p className="max-w-[300px] truncate text-xs text-muted-foreground">
              {item.description}
            </p>
          ) : null}
        </td>
        <td className="px-3 py-3">
          <select
            aria-label={`Status for ${item.title}`}
            disabled={!canEdit}
            value={item.status}
            onChange={(event) =>
              patch({ status: event.target.value as ChannelListItem["status"] })
            }
            className="w-full bg-transparent text-xs"
          >
            <option value="todo">To do</option>
            <option value="in_progress">In progress</option>
            <option value="done">Done</option>
          </select>
        </td>
        <td className="px-3 py-3">
          <select
            aria-label={`Assignee for ${item.title}`}
            disabled={!canEdit}
            value={item.assignee_id ?? ""}
            onChange={(event) =>
              patch({ assignee_id: event.target.value || null })
            }
            className="w-full bg-transparent text-xs"
          >
            <option value="">Unassigned</option>
            {members.map((id) => (
              <option key={id} value={id}>
                {byId.get(id)?.full_name ?? "Member"}
              </option>
            ))}
          </select>
        </td>
        <td className="px-3 py-3">
          <input
            aria-label={`Due date for ${item.title}`}
            type="date"
            disabled={!canEdit}
            value={item.due_date ?? ""}
            onChange={(event) =>
              patch({ due_date: event.target.value || null })
            }
            className="w-full bg-transparent text-xs"
          />
        </td>
        <td className="px-3 py-3">
          <select
            aria-label={`Priority for ${item.title}`}
            disabled={!canEdit}
            value={item.priority}
            onChange={(event) =>
              patch({
                priority: event.target.value as ChannelListItem["priority"],
              })
            }
            className="w-full bg-transparent text-xs"
          >
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
        </td>
        <td className="px-2 py-3">
          {canEdit ? (
            <button
              type="button"
              aria-label={`Delete ${item.title}`}
              onClick={() =>
                confirmDelete(`Delete ${item.title}?`, 'This cannot be undone.', () =>
                  remove.mutate(item, { onError: (error) => toast.error(errorText(error)) }),
                )}
              className="rounded p-1 text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </td>
      </tr>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>List item</DialogTitle>
          </DialogHeader>
          <label className="space-y-1 text-xs font-medium">
            Name
            <Input
              value={title}
              maxLength={500}
              onChange={(event) => setTitle(event.target.value)}
              disabled={!canEdit}
            />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Details
            <Textarea
              value={description}
              maxLength={10000}
              onChange={(event) => setDescription(event.target.value)}
              rows={5}
              disabled={!canEdit}
            />
          </label>
          {item.source_message_id ? (
            <Link
              className="text-xs text-primary hover:underline"
              to={`/chat/${item.channel_id}#m-${item.source_message_id}`}
            >
              Open source message
            </Link>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(false)}>
              Close
            </Button>
            {canEdit ? (
              <Button
                onClick={() => void saveDetail()}
                disabled={update.isPending}
              >
                Save changes
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function WorkflowView({
  tab,
  tabs,
  canEdit,
}: {
  tab: ChannelTab;
  tabs: ChannelTab[];
  canEdit: boolean;
}) {
  const run = useRunChannelWorkflow();
  const [input, setInput] = useState("");
  const target = tabs.find(
    (candidate) => candidate.id === tab.workflow_target_tab_id,
  );
  const execute = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await run.mutateAsync({ tab, input });
      setInput("");
      toast.success("Workflow ran");
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_1fr]">
      <div className="rounded-xl border border-border bg-card p-6 shadow-sm">
        <p className="mb-4 text-[12px] font-medium text-muted-foreground">
          How it works
        </p>
        <div className="space-y-4">
          <div className="flex gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
              1
            </span>
            <div>
              <p className="text-sm font-medium">Trigger</p>
              <p className="text-xs text-muted-foreground">
                {tab.workflow_trigger === "keyword"
                  ? `A message contains “${tab.workflow_keyword}”`
                  : "A channel member starts it"}
              </p>
            </div>
          </div>
          <div className="flex gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
              2
            </span>
            <div>
              <p className="text-sm font-medium">Action</p>
              <p className="text-xs text-muted-foreground">
                {tab.workflow_action === "list_item"
                  ? `Add an item to ${target?.title ?? "a list"}`
                  : "Post a message in this conversation"}
              </p>
            </div>
          </div>
        </div>
        <div className="mt-5 rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">
          {tab.workflow_body}
        </div>
      </div>
      <div className="rounded-xl border border-border bg-card p-6 shadow-sm">
        <p className="mb-4 text-[12px] font-medium text-muted-foreground">
          Run workflow
        </p>
        {tab.workflow_trigger === "manual" ? (
          canEdit ? (
            <form
              onSubmit={(event) => void execute(event)}
              className="space-y-3"
            >
              <label className="block space-y-1.5 text-xs font-medium">
                Input for {"{{input}}"}
                <Textarea
                  value={input}
                  maxLength={2000}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder="Enter details for this run"
                  rows={4}
                />
              </label>
              <Button type="submit" disabled={run.isPending}>
                Run now
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              Join the channel to run this workflow.
            </p>
          )
        ) : (
          <p className="text-sm text-muted-foreground">
            This workflow runs automatically when a new message includes{" "}
            <strong>{tab.workflow_keyword}</strong>.
          </p>
        )}
      </div>
    </div>
  );
}
