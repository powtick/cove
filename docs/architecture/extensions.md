# Hub modules and IM channels

The hub's own features (push, scheduled tasks, plugins, topics, the inbox, IM channels, backup) are built-in modules that can be switched on and off. Plugins, which connect Cove to other services, are described in [plugins.md](plugins.md).

## 1. Built-in hub modules

The push module in `hub/modules/push/` generates desktop events and iOS encrypted bodies from committed turns and cards, and provides the `/notify` event stream with heartbeats plus the `POST /presence` bound to that stream; the persisted notification and receiver model is in `hub/db/repos/notification-model.ts`, shared by repositories and push. What an event asks of the person or tells them is read in `hub/notices/`, and `hub/sessions/follower.ts` reads a session's events page by page for one reader, each with a cursor of its own: neither belongs to a module.

Push, scheduled tasks, [topics](topics.md), the [inbox](inbox.md), IM channels and backup are each a hub module. They are released with the hub, run in the hub process and use the operation layer directly. The module `plugins` runs programs of others, each in its own process ([plugins.md](plugins.md)).

- **Switches**: switched in the hub configuration (`modules`, see [deployment.md](deployment.md#hub-configuration)). Push, automations, plugins, topics, the inbox and backup are on by default; IM channels are off until they are built. Core features such as sessions, devices, pairing and attachments are not modules and are always on.
- **Clients show what is on**: the hub lists the enabled modules in the `_cove/hello` reply (`modules`, see [api.md](api.md#2-version-negotiation-and-connection-setup)), and clients render pages and settings, and subscribe to topics, only for those modules; a disabled module's page does not appear at all.
- **Disabled modules**: their operations all return the fixed error `module_disabled { module }`, no half-working. The table's `module` field registers each item's ownership, with core operations filled with `null` and notification preferences belonging to `push`; `presence/report` is core, since push and others read where the person is; `domain/update_settings` checks backup settings by `key`, see the operation table ([operations.md](operations.md#2-operation-table-ops)).
- The push module takes events from the hub's committed timeline and assigns them uniformly to the desktop stream or the phone to-do. Dialog confirmations and other pending cards share the notification switch, and after the notification is tapped the request is handled in the session. When a dialog's title or the final reply arrives late, the original notification is silently updated. When disabled, backlog tasks are cancelled and requests elapsed during the shutdown are remembered; after re-enabling it continues from new notifications. See [Push rules](push.md).
- **Modules talk only through the event bus**: they do not call other modules directly, only through the hub's event bus (for example push and the IM channel both subscribe to "session pending" and "turn ended"). Turning one off leaves the others running. One exception: automations hand the notification of a run no session tells about straight to push (`hub/schedules/wire.ts`), which sends none while it is off.

## 2. IM channels

The IM channel is a built-in hub module (section 1) that lets the user talk to sessions inside an IM.

- **One generic channel interface**: a session's messages and cards are sent to the bound chat; replies in the chat become `session/prompt` for this session, and buttons on cards become `interaction/respond`, going through the same operations as clients, the same gateway and the same source stamping.
- **The first implementation is Feishu**, done in M5; how binding works and what messages and cards look like will be decided when M5 starts. Future IMs are added through the same interface.
