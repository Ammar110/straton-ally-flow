import { useEffect } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// Chat tables are not yet in the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export type ChannelTabKind = "canvas" | "link" | "folder" | "list" | "workflow";
export type WorkflowTrigger = "manual" | "keyword";
export type WorkflowAction = "message" | "list_item";

export interface ChannelTab {
  id: string;
  channel_id: string;
  kind: ChannelTabKind;
  title: string;
  position: number;
  hidden: boolean;
  parent_id: string | null;
  url: string | null;
  content: string;
  workflow_trigger: WorkflowTrigger | null;
  workflow_keyword: string | null;
  workflow_action: WorkflowAction | null;
  workflow_body: string | null;
  workflow_target_tab_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelListItem {
  id: string;
  channel_id: string;
  tab_id: string;
  title: string;
  description: string;
  status: "todo" | "in_progress" | "done";
  priority: "low" | "normal" | "high";
  assignee_id: string | null;
  due_date: string | null;
  source_message_id: string | null;
  created_at: string;
}

export interface ChannelFile {
  id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  storage_path: string;
  created_at: string;
  message_id: string;
}

export interface SharedLink {
  url: string;
  messageId: string;
  createdAt: string;
}

export interface FolderFile {
  id: string;
  folder_id: string;
  attachment_id: string;
  message_attachments: ChannelFile;
}

const keys = {
  tabs: (channelId: string) => ["chat", "tabs", channelId] as const,
  items: (tabId: string) => ["chat", "list-items", tabId] as const,
  files: (channelId: string) => ["chat", "files", channelId] as const,
  links: (channelId: string) => ["chat", "links", channelId] as const,
  folderFiles: (folderId: string) =>
    ["chat", "folder-files", folderId] as const,
};

function resultData<T>(result: {
  data: T | null;
  error: { message: string } | null;
}): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

export function useChannelTabs(channelId: string) {
  return useQuery({
    queryKey: keys.tabs(channelId),
    queryFn: async () =>
      resultData<ChannelTab[]>(
        await db
          .from("channel_tabs")
          .select("*")
          .eq("channel_id", channelId)
          .order("position")
          .order("created_at"),
      ) ?? [],
  });
}

export function useChannelListItems(tabId: string) {
  return useQuery({
    queryKey: keys.items(tabId),
    queryFn: async () =>
      resultData<ChannelListItem[]>(
        await db
          .from("channel_list_items")
          .select("*")
          .eq("tab_id", tabId)
          .order("created_at", { ascending: false }),
      ) ?? [],
  });
}

export function useChannelFiles(channelId: string) {
  return useInfiniteQuery({
    queryKey: keys.files(channelId),
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      resultData<ChannelFile[]>(
        await db
          .from("message_attachments")
          .select(
            "id, file_name, mime_type, size_bytes, storage_path, created_at, message_id",
          )
          .eq("channel_id", channelId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(pageParam * 100, pageParam * 100 + 99),
      ) ?? [],
    getNextPageParam: (lastPage, pages) =>
      lastPage.length === 100 ? pages.length : undefined,
  });
}

export function useSharedLinks(channelId: string) {
  return useInfiniteQuery({
    queryKey: keys.links(channelId),
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const messages =
        resultData<{ id: string; body: string; created_at: string }[]>(
          await db
            .from("messages")
            .select("id, body, created_at")
            .eq("channel_id", channelId)
            .is("deleted_at", null)
            .ilike("body", "%http%")
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(pageParam * 100, pageParam * 100 + 99),
        ) ?? [];
      return {
        links: messages.flatMap((message) =>
          [...message.body.matchAll(/https?:\/\/[^\s<>"']+/gi)].map(
            ([url]) => ({
              url: url.replace(/[),.!?]+$/, ""),
              messageId: message.id,
              createdAt: message.created_at,
            }),
          ),
        ),
        hasMore: messages.length === 100,
      };
    },
    getNextPageParam: (lastPage, pages) =>
      lastPage.hasMore ? pages.length : undefined,
  });
}

export function useFolderFiles(folderId: string) {
  return useQuery({
    queryKey: keys.folderFiles(folderId),
    queryFn: async () =>
      resultData<FolderFile[]>(
        await db
          .from("channel_folder_files")
          .select(
            "id, folder_id, attachment_id, message_attachments(id, file_name, mime_type, size_bytes, storage_path, created_at, message_id)",
          )
          .eq("folder_id", folderId)
          .order("created_at"),
      ) ?? [],
  });
}

export function useAddFolderFile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      channel_id: string;
      folder_id: string;
      attachment_id: string;
    }) =>
      resultData<FolderFile>(
        await db
          .from("channel_folder_files")
          .insert(input)
          .select("id, folder_id, attachment_id")
          .single(),
      ),
    onSuccess: (file) => {
      void client.invalidateQueries({
        queryKey: keys.folderFiles(file.folder_id),
      });
    },
  });
}

export function useRemoveFolderFile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (file: FolderFile) => {
      resultData(
        await db.from("channel_folder_files").delete().eq("id", file.id),
      );
      return file;
    },
    onSuccess: (file) => {
      void client.invalidateQueries({
        queryKey: keys.folderFiles(file.folder_id),
      });
    },
  });
}

export function useChannelResourceChanges(channelId: string) {
  const client = useQueryClient();
  useEffect(() => {
    const channel = supabase
      .channel(`channel-resources:${channelId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "channel_tabs",
          filter: `channel_id=eq.${channelId}`,
        },
        () => {
          void client.invalidateQueries({ queryKey: keys.tabs(channelId) });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "channel_list_items",
          filter: `channel_id=eq.${channelId}`,
        },
        () => {
          void client.invalidateQueries({ queryKey: ["chat", "list-items"] });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_attachments",
          filter: `channel_id=eq.${channelId}`,
        },
        () => {
          void client.invalidateQueries({ queryKey: keys.files(channelId) });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "channel_folder_files",
          filter: `channel_id=eq.${channelId}`,
        },
        () => {
          void client.invalidateQueries({ queryKey: ["chat", "folder-files"] });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "messages",
          filter: `channel_id=eq.${channelId}`,
        },
        () => {
          void client.invalidateQueries({ queryKey: keys.links(channelId) });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [channelId, client]);
}

export function useCreateChannelTab() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: Partial<ChannelTab> &
        Pick<ChannelTab, "channel_id" | "kind" | "title">,
    ) =>
      resultData<ChannelTab>(
        await db.from("channel_tabs").insert(input).select("*").single(),
      ),
    onSuccess: (tab) => {
      client.setQueryData<ChannelTab[]>(keys.tabs(tab.channel_id), (current) =>
        current ? [...current.filter((item) => item.id !== tab.id), tab].sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at)) : [tab],
      );
      void client.invalidateQueries({ queryKey: keys.tabs(tab.channel_id) });
    },
  });
}

export function useUpdateChannelTab() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      tab,
      patch,
    }: {
      tab: ChannelTab;
      patch: Partial<ChannelTab>;
    }) =>
      resultData<ChannelTab>(
        await db
          .from("channel_tabs")
          .update(patch)
          .eq("id", tab.id)
          .select("*")
          .single(),
      ),
    onSuccess: (tab) => {
      client.setQueryData<ChannelTab[]>(keys.tabs(tab.channel_id), (current) =>
        current?.map((item) => item.id === tab.id ? tab : item).sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at)),
      );
      void client.invalidateQueries({ queryKey: keys.tabs(tab.channel_id) });
    },
  });
}

export function useDeleteChannelTab() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (tab: ChannelTab) => {
      resultData(await db.from("channel_tabs").delete().eq("id", tab.id));
      return tab;
    },
    onSuccess: (tab) => {
      client.setQueryData<ChannelTab[]>(keys.tabs(tab.channel_id), (current) => current?.filter((item) => item.id !== tab.id && item.parent_id !== tab.id));
      void client.invalidateQueries({ queryKey: keys.tabs(tab.channel_id) });
    },
  });
}

export function useCreateListItem() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: Pick<ChannelListItem, "channel_id" | "tab_id" | "title"> &
        Partial<ChannelListItem>,
    ) =>
      resultData<ChannelListItem>(
        await db.from("channel_list_items").insert(input).select("*").single(),
      ),
    onSuccess: (item) => {
      void client.invalidateQueries({ queryKey: keys.items(item.tab_id) });
    },
  });
}

export function useUpdateListItem() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      item,
      patch,
    }: {
      item: ChannelListItem;
      patch: Partial<ChannelListItem>;
    }) =>
      resultData<ChannelListItem>(
        await db
          .from("channel_list_items")
          .update(patch)
          .eq("id", item.id)
          .select("*")
          .single(),
      ),
    onSuccess: (item) => {
      void client.invalidateQueries({ queryKey: keys.items(item.tab_id) });
    },
  });
}

export function useDeleteListItem() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (item: ChannelListItem) => {
      resultData(
        await db.from("channel_list_items").delete().eq("id", item.id),
      );
      return item;
    },
    onSuccess: (item) => {
      void client.invalidateQueries({ queryKey: keys.items(item.tab_id) });
    },
  });
}

export function useRunChannelWorkflow() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ tab, input }: { tab: ChannelTab; input: string }) => {
      resultData(
        await db.rpc("run_channel_workflow", {
          _tab_id: tab.id,
          _input: input,
        }),
      );
      return tab;
    },
    onSuccess: (tab) => {
      if (tab.workflow_target_tab_id)
        void client.invalidateQueries({
          queryKey: keys.items(tab.workflow_target_tab_id),
        });
    },
  });
}
