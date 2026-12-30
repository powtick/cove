// Session checkout identity persisted by the hub and verified against the node's Git registry on restore.
import * as z from "zod";
import { samePathFor } from "../../shared/path-forms.js";
import { CoveWorkspaceSchema, type Worktree } from "../../shared/schemas/workspace.js";
import { Id } from "./common.js";

export const CheckoutSchema = z.object({ workspace: Id, path: z.string().min(1), project_path: z.string().min(1).optional(), branch: z.string().optional() });
export type Checkout = z.infer<typeof CheckoutSchema>;

/** Keep the project root even if a linked checkout and the registration both go away. */
export function checkoutOf(workspace: string, root: string, tree?: Pick<Worktree, "path" | "branch">) {
  const path = tree?.path ?? root;
  return { workspace, path, ...(path !== root && { project_path: root }), ...(tree?.branch !== undefined && { branch: tree.branch }) };
}

/** A new registration of the same project has a different workspace ID. */
export function workspaceForCheckout(workspaces: readonly ReportedWorkspace[], checkout: Checkout, platform: string): ReportedWorkspace | undefined {
  const root = checkout.project_path ?? checkout.path;
  return workspaces.find((ws) => ws.id === checkout.workspace || samePathFor(platform, ws.path, root));
}

export const RestoreCheckoutParams = z.object({ checkout: CheckoutSchema, worktree: Id.optional(), preview: z.boolean(), location: z.enum(["main", "new_branch"]).optional() });
export const RestoreCheckoutResult = z.discriminatedUnion("needs", [
  z.object({ needs: z.literal("ready"), checkout: CheckoutSchema, worktree: Id.optional() }),
  z.object({ needs: z.enum(["checkout", "location"]) }),
]);

// Local refs travel on the node control plane so archive lists also work offline.
export const ReportedWorkspaceSchema = CoveWorkspaceSchema.omit({ position: true, home_name: true }).extend({ local_branches: z.array(z.string()).optional() });
export type ReportedWorkspace = z.infer<typeof ReportedWorkspaceSchema>;
