import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelResourceBar } from "@/features/chat/components/ChannelResources";
import type { ChannelTab } from "@/features/chat/channel-resources";

const state = vi.hoisted(() => ({
  tabs: [] as ChannelTab[],
  create: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/features/chat/channel-resources", () => ({
  useChannelTabs: () => ({
    data: state.tabs,
    isLoading: false,
    isError: false,
  }),
  useChannelResourceChanges: () => undefined,
  useCreateChannelTab: () => ({ mutateAsync: state.create, isPending: false }),
  useUpdateChannelTab: () => ({ mutateAsync: state.update, isPending: false }),
  useDeleteChannelTab: () => ({ mutate: vi.fn() }),
}));

describe("conversation resource tabs", () => {
  beforeEach(() => {
    state.tabs = [];
    state.create
      .mockReset()
      .mockResolvedValue({
        id: "new-canvas",
        channel_id: "channel-1",
        kind: "canvas",
      });
    state.update.mockReset();
  });

  it("shows visible channel tabs and keeps hidden and folder links out of the header", () => {
    state.tabs = [
      {
        id: "canvas-1",
        title: "Team notes",
        kind: "canvas",
        hidden: false,
        parent_id: null,
        position: 0,
        created_at: "2026-11-30T00:00:00Z",
      },
      {
        id: "list-1",
        title: "Hidden tracker",
        kind: "list",
        hidden: true,
        parent_id: null,
        position: 1,
        created_at: "2026-11-30T00:00:00Z",
      },
      {
        id: "link-1",
        title: "Folder link",
        kind: "link",
        hidden: false,
        parent_id: "folder-1",
        position: 2,
        created_at: "2026-11-30T00:00:00Z",
      },
    ] as ChannelTab[];
    render(
      <ChannelResourceBar
        channelId="channel-1"
        active="messages"
        onActiveChange={vi.fn()}
        canEdit={false}
      />,
    );
    expect(screen.getByRole("tab", { name: "Messages" })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Files & links" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Team notes" })).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "Hidden tracker" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "Folder link" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add tab" }),
    ).not.toBeInTheDocument();
  });

  it("creates a canvas from the add menu and opens its tab", async () => {
    const onActiveChange = vi.fn();
    render(
      <ChannelResourceBar
        channelId="channel-1"
        active="messages"
        onActiveChange={onActiveChange}
        canEdit
      />,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Add tab" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Canvas" }));
    fireEvent.change(screen.getByPlaceholderText("Canvas name"), {
      target: { value: "Project brief" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add tab" }));
    await waitFor(() =>
      expect(state.create).toHaveBeenCalledWith(
        expect.objectContaining({
          channel_id: "channel-1",
          kind: "canvas",
          title: "Project brief",
        }),
      ),
    );
    expect(onActiveChange).toHaveBeenCalledWith("new-canvas");
  });
});
