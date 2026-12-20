import { findElements, findElementsFrames, generateTree, generateTreeFrames, pageText, pageTextFrames, setValue } from "./a11y"
import { tabContext, withIndicator } from "./tabs"
import type { ToolContext, ToolMap, ToolResult } from "./types"
import { requireString, treeOptions, truncate } from "./types"
import { t } from "../../shared/i18n/runtime"

async function resolveTab(args: Record<string, unknown>, ctx: ToolContext): Promise<number> {
  const requested = typeof args.tabId === "number" ? args.tabId : undefined
  return (await ctx.tabs.resolveTab(ctx.sessionID, requested)).tabId
}

function wantsAllFrames(args: Record<string, unknown>): boolean {
  return args.frames === "all" || args.all_frames === true || args.allFrames === true
}

export const pageTools: ToolMap = {
  async read_page(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    const allFrames = wantsAllFrames(args)
    return withIndicator(ctx, tabId, allFrames ? t("activity.readingPageAllFrames") : t("activity.readingPage"), async () => {
      if (allFrames) {
        const tree = await generateTreeFrames(tabId, treeOptions(args))
        const tabs = await tabContext(ctx, tabId)
        if (!tree.combined.trim()) {
          return {
            content: `No accessible elements found in ${tree.frames.length} frame(s).\n\n${tabs}`,
            metadata: { count: 0, frames: tree.frames.length },
          }
        }
        const header = `Frames read: ${tree.frames.length} (iframe refs use the f<frameId>_ref_N prefix).`
        return {
          content: `${header}\n\n${truncate(tree.combined)}\n\n${tabs}`,
          metadata: { count: tree.count, frames: tree.frames.length },
        }
      }
      const tree = await generateTree(tabId, 0, treeOptions(args))
      const tabs = await tabContext(ctx, tabId)
      if (!tree.pageContent.trim()) {
        return {
          content: `No accessible elements found.\n\nViewport: ${tree.viewport.width}x${tree.viewport.height}\n\n${tabs}`,
          metadata: { count: 0, frames: 1 },
        }
      }
      return {
        content: `${truncate(tree.pageContent)}\n\nViewport: ${tree.viewport.width}x${tree.viewport.height}\n\n${tabs}`,
        metadata: { count: tree.count, frames: 1 },
      }
    })
  },

  async find(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    const query = requireString(args, "query")
    const max = typeof args.max_results === "number" ? Math.min(Math.max(args.max_results, 1), 50) : 20
    const allFrames = wantsAllFrames(args)
    return withIndicator(ctx, tabId, `Searching: ${query}`, async () => {
      const elements = allFrames
        ? await findElementsFrames(tabId, query, max)
        : await findElements(tabId, 0, query, max)
      const chosen = elements.slice(0, max)
      if (chosen.length === 0) {
        return {
          content: `No elements found for "${query}".\nTry simpler terms or use read_page with filter "interactive".`,
        }
      }
      const lines = chosen.map(
        (element) =>
          `- ${element.ref}: ${element.role}${element.name ? ` "${element.name}"` : ""}${
            element.type ? ` (${element.type})` : ""
          }${element.disabled ? " (disabled)" : ""}`,
      )
      const frameNote = allFrames ? " across all frames" : ""
      return {
        content: `Found ${chosen.length} element(s) for "${query}"${frameNote}:\n\n${lines.join(
          "\n",
        )}\n\n${await tabContext(ctx, tabId)}`,
        metadata: { count: chosen.length },
      }
    })
  },

  async get_page_text(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    const max = typeof args.max_chars === "number" ? Math.min(Math.max(args.max_chars, 1000), 200_000) : 50_000
    const allFrames = wantsAllFrames(args)
    return withIndicator(ctx, tabId, "Extracting text", async () => {
      const page = allFrames ? await pageTextFrames(tabId, max) : await pageText(tabId, 0, max)
      if (!page.text.trim()) throw new Error("The page has no readable text.")
      return {
        content: `Title: ${page.title}\nURL: ${page.url}\nSource: <${page.source}>\n---\n${truncate(
          page.text,
          max,
        )}`,
        metadata: { source: page.source, frames: allFrames ? "all" : "main" },
      }
    })
  },

  async form_input(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    const ref = requireString(args, "ref")
    const value =
      typeof args.value === "string"
        ? args.value
        : typeof args.value === "number" || typeof args.value === "boolean"
          ? String(args.value)
          : ""
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    const allowed = await ctx.ask({
      kind: "action",
      tool: "form_input",
      title: t("permission.ask.fillField", { ref }),
      detail: tab?.title,
      url: tab?.url,
      text: value.slice(0, 2000),
    })
    if (!allowed) return { content: "Fill denied by the user." }
    const result = await withIndicator(ctx, tabId, `Filling ${ref}`, () => setValue(tabId, ref, value))
    if (!result.ok) throw new Error(result.error ?? "Failed to fill the field.")
    return {
      content: `Field ${ref} filled.\n\n${await tabContext(ctx, tabId)}`,
      metadata: { ref },
    }
  },
}
