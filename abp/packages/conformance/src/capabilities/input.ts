/**
 * Inputs: prompts, the queue, steering, interrupts, `ext`, file references
 * and attachments.
 */
import { defineAgent } from "@agent-bridge/adapter";
import { type AttachmentParams, type InputPart, type InputReceipt, knownItemBody, type PendingInput, type Turn, type UserMessageBody } from "@agent-bridge/protocol";
import { type CapabilityCase, check, define, equal, text, without } from "./case.js";
import { lastPrompt } from "./echo-script.js";

export const inputCases: CapabilityCase[] = [
  define({
    card: "session.prompt@1",
    title: "accepted at once; a repeated input_id is replayed and typed once; delivered exactly once",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts: text("hello") })) as InputReceipt;
      equal([receipt.state, receipt.replayed], ["sending", false], "receipt");
      const again = (await phone.call("session/prompt", { session, input_id: "in-1", parts: text("hello") })) as InputReceipt;
      equal(again.replayed, true, "replayed");
      equal(world.typed(session).split("hello").length - 1, 1, "typed once");
      const mismatch = await phone.fails("session/prompt", { session, input_id: "in-1", parts: text("other") });
      equal(mismatch, "idempotency_mismatch", "same id, other content");
      await script.deliver!(world, session);
      const delivered = phone.snapshot(session).items.filter((i) => (i.body as { input_id?: string }).input_id === "in-1");
      equal(delivered.length, 1, "one user message");
      equal(phone.snapshot(session).inputs, [], "nothing pending");
    },
  }),

  define({
    card: "session.prompt@1",
    title: "a multiline prompt is delivered verbatim as one user message",
    needs: ["deliver"],
    run: async ({ world, script }) => {
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const prompt = "first\nsecond";
      await phone.call("session/prompt", { session, input_id: "in-1", parts: text(prompt) });
      await script.deliver!(world, session);
      const snapshot = phone.snapshot(session);
      const messages = snapshot.items.map((item) => knownItemBody(item.body)).filter((body) => body?.type === "user_message");
      equal(
        messages.map((m) => m.text),
        [prompt],
        "one message with the original line break",
      );
      equal(messages[0]?.input_id, "in-1", "the message confirms the input");
      equal(snapshot.inputs, [], "nothing pending");
    },
  }),

  define({
    card: "session.prompt@1",
    title: "typed but never confirmed: unknown after the delivery timeout, never typed again; a late match still delivers",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await phone.call("session/prompt", { session, input_id: "in-1", parts: text("slow") });
      await world.advance(16_000);
      const input = phone.snapshot(session).inputs.find((i) => i.id === "in-1");
      equal(input?.state, "unknown", "unknown");
      equal(phone.snapshot(session).session.queue_paused?.reason, "delivery_unknown", "queue paused");
      await script.deliver!(world, session, "slow");
      equal(phone.snapshot(session).inputs, [], "delivered after all");
    },
  }),

  define({
    card: "session.prompt@1",
    title: "a taken input stays sending past the 15 s timeout and is delivered when its user message arrives at 20 s",
    needs: ["deliver", "take"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const prompt = { session, input_id: "in-1", parts: text("later, please") };
      await phone.call("session/prompt", prompt);
      await script.take!(world, session);
      await world.advance(20_000);
      const input = phone.snapshot(session).inputs.find((i) => i.id === "in-1");
      equal([input?.state, phone.snapshot(session).session.queue_paused], ["sending", undefined], "still sending, the queue not paused");
      await script.deliver!(world, session);
      const receipt = (await phone.call("session/prompt", prompt)) as InputReceipt;
      equal([receipt.state, receipt.replayed], ["delivered", true], "delivered receipt");
      equal(phone.snapshot(session).inputs, [], "nothing pending");
      const messages = phone.snapshot(session).items.filter((i) => (i.body as { input_id?: string }).input_id === "in-1");
      equal(messages.length, 1, "one user message");
    },
  }),

  define({
    card: "session.commands@1",
    title: "a prompt whose text starts with / naming a command that opens a picker is refused with command_interactive; other commands are typed as they are",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const interactive = phone.snapshot(session).session.commands?.find((c) => c.interactive);
      const plain = phone.snapshot(session).session.commands?.find((c) => !c.interactive);
      check(interactive !== undefined && plain !== undefined, "the session lists an interactive and a plain command");
      const typed = world.typed(session);
      equal(await phone.fails("session/prompt", { session, input_id: "p1", parts: text(`/${interactive!.name}`) }), "command_interactive", "interactive");
      equal(world.typed(session), typed, "nothing typed");
      equal(phone.snapshot(session).inputs, [], "nothing pending");
      const receipt = (await phone.call("session/prompt", { session, input_id: "p2", parts: text(`/${plain!.name}`) })) as InputReceipt;
      equal(receipt.state, "sending", "a plain command is a prompt like any other");
      check(world.typed(session).includes(`/${plain!.name}`), "typed as it is");
    },
  }),

  define({
    card: "session.prompt@1",
    title: "ext travels with the input: receipt, pending input, user message and the turn it starts",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const ext = { _app: { from: "chat" } };
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts: text("hi"), ext })) as InputReceipt;
      equal(receipt.ext, ext, "receipt ext");
      equal(phone.snapshot(session).inputs.find((i) => i.id === "in-1")?.ext, ext, "pending input ext");
      await script.deliver!(world, session);
      const message = phone.snapshot(session).items.find((i) => (i.body as { input_id?: string }).input_id === "in-1");
      equal(message?.ext, ext, "user message ext");
      const turn = phone.snapshot(session).turns.find((t: Turn) => t.id === message?.turn);
      equal([turn?.input, turn?.ext], ["in-1", ext], "turn input and ext");
      const big = await phone.fails("session/prompt", { session, input_id: "in-2", parts: text("x"), ext: { _app: "x".repeat(20_000) } });
      equal(big, "invalid_params", "ext over max_ext_bytes");
    },
  }),

  define({
    card: "session.queue@1",
    title: "prompts while busy are queued and sent one by one after the turn ends; reject answers not_idle",
    needs: ["deliver", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "first");
      const busy = await phone.fails("session/prompt", { session, input_id: "r", parts: text("no"), when_busy: "reject" });
      equal(busy, "not_idle", "rejected while busy");
      const a = (await phone.call("session/prompt", { session, input_id: "a", parts: text("second") })) as InputReceipt;
      const b = (await phone.call("session/prompt", { session, input_id: "b", parts: text("third") })) as InputReceipt;
      equal([a.state, b.state], ["queued", "queued"], "queued");
      equal(
        phone.snapshot(session).inputs.map((i: PendingInput) => [i.id, i.position]),
        [
          ["a", 1],
          ["b", 2],
        ],
        "positions",
      );
      check(!world.typed(session).includes("second"), "nothing typed yet");
      await script.endTurn!(world, session);
      check(world.typed(session).includes("second") && !world.typed(session).includes("third"), "the first queued input is sent");
      await script.deliver!(world, session);
      await script.endTurn!(world, session);
      check(world.typed(session).includes("third"), "then the next one");
    },
  }),

  define({
    card: "session.queue_edit@1",
    title: "update needs the current rev; move reorders for everyone; cancel withdraws",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      await script.deliver!(world, session, "busy");
      await phone.call("session/prompt", { session, input_id: "a", parts: text("A") });
      await phone.call("session/prompt", { session, input_id: "b", parts: text("B") });
      const rev = phone.snapshot(session).inputs.find((i) => i.id === "a")!.rev;
      await tablet.call("input/update", { session, input_id: "a", parts: text("A2"), expected_rev: rev });
      equal(await phone.fails("input/update", { session, input_id: "a", parts: text("A3"), expected_rev: rev }), "stale_request", "stale rev");
      await phone.call("input/move", { session, input_id: "b", before: "a" });
      const byPosition = (inputs: readonly PendingInput[]) => [...inputs].sort((x, y) => (x.position ?? 0) - (y.position ?? 0)).map((i) => [i.id, i.position]);
      equal(
        byPosition(tablet.snapshot(session).inputs),
        [
          ["b", 1],
          ["a", 2],
        ],
        "moved, seen by the other client",
      );
      await phone.call("input/cancel", { session, input_id: "b" });
      equal(
        tablet.snapshot(session).inputs.map((i) => i.id),
        ["a"],
        "cancelled",
      );
    },
  }),

  define({
    card: "session.steering@1",
    title: "steering needs a running turn; it joins that turn",
    needs: ["deliver", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      equal(await phone.fails("session/steer", { session, input_id: "s0", parts: text("too early") }), "not_working", "idle");
      await script.deliver!(world, session, "work");
      const turn = phone.snapshot(session).session.state.turn!;
      equal(await phone.fails("session/steer", { session, input_id: "s1", parts: text("x"), turn: "other" }), "not_working", "another turn");
      await phone.call("session/steer", { session, input_id: "s2", parts: text("also this"), turn });
      await (script.deliverSteer ?? script.deliver)!(world, session, lastPrompt(world, session));
      const steered = phone.snapshot(session).items.find((i) => (i.body as { input_id?: string }).input_id === "s2");
      equal([steered?.turn, (steered?.body as { delivery?: string })?.delivery], [turn, "steer"], "joined the running turn");
    },
  }),

  define({
    card: "session.interrupt@1",
    title: "not working: not_working and no keys; working: the turn ends interrupted, open interactions are cancelled, the queue pauses",
    needs: ["deliver", "endTurn", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const typedBefore = world.typed(session);
      equal(await phone.fails("session/interrupt", { session }), "not_working", "idle");
      equal(world.typed(session), typedBefore, "no keys");
      await script.deliver!(world, session, "long job");
      await world.output(session, "\x1b]7501;state=working\x07");
      const { interaction } = await script.permission!(world, session, "rm");
      await phone.call("session/prompt", { session, input_id: "q", parts: text("later") });
      await phone.call("session/interrupt", { session });
      await script.endTurn!(world, session, { interrupted: true });
      const snapshot = phone.snapshot(session);
      equal(snapshot.turns.at(-1)?.status, "interrupted", "turn interrupted");
      equal(snapshot.interactions.find((i) => i.id === interaction)?.state, "cancelled", "interaction cancelled");
      equal(snapshot.interactions.find((i) => i.id === interaction)?.resolution?.cancel_reason, "interrupted", "interaction cancellation reason");
      equal(snapshot.session.queue_paused?.reason, "interrupted", "queue paused");
      check(!world.typed(session).includes("later"), "the queued input waits");
      await phone.call("input/resume", { session });
      check(world.typed(session).includes("later"), "sent after resuming");
    },
  }),

  define({
    card: "input.mentions@1",
    title: "a file part is typed in the agent's reference form and the delivered user_message carries the reference",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const parts: InputPart[] = [
        { type: "text", text: "explain" },
        { type: "file", path: "src/app.ts" },
      ];
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts })) as InputReceipt;
      equal(receipt.state, "sending", "accepted");
      equal(phone.snapshot(session).inputs.find((i) => i.id === "in-1")?.parts, parts, "the parts as sent");
      equal(lastPrompt(world, session), "explain @src/app.ts", "the reference written into the text the agent's way");
      await script.deliver!(world, session);
      const message = phone.snapshot(session).items.find((i) => (i.body as { input_id?: string }).input_id === "in-1");
      check((message?.body as UserMessageBody | undefined)?.text.includes("src/app.ts"), `the delivered message carries it: ${JSON.stringify(message?.body)}`);
      equal(phone.snapshot(session).inputs, [], "delivered");
    },
  }),

  define({
    card: "input.attachments@1",
    title: "an image part is taken with the input and the delivered user_message carries the attachment",
    needs: ["deliverAttachment"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const image = { type: "image" as const, ref: "upload-1", mime: "image/png", name: "screen.png" };
      const parts: InputPart[] = [{ type: "text", text: "what is wrong here?" }, image];
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts })) as InputReceipt;
      check(receipt.state === "sending" || receipt.state === "queued", `accepted: ${receipt.state}`);
      equal(phone.snapshot(session).inputs.find((i) => i.id === "in-1")?.parts, parts, "the parts as sent");
      equal(world.staged, ["upload-1"], "the product was asked to stage it");
      const typed = lastPrompt(world, session);
      check(typed.includes(`${world.stagingDir}/upload-1`), `its staged path was typed with the text: ${JSON.stringify(typed)}`);
      await script.deliverAttachment!(world, session, image);
      const message = phone.snapshot(session).items.find((i) => (i.body as { input_id?: string }).input_id === "in-1");
      equal(
        ((message?.body as UserMessageBody | undefined)?.attachments ?? []).map((a) => a.kind),
        ["image"],
        "the delivered message carries the image",
      );
      equal(phone.snapshot(session).inputs, [], "delivered");
    },
  }),

  define({
    card: "input.attachments@1",
    title: "an ordinary file alone sends its staged path and the delivered user_message keeps the upload reference",
    needs: ["deliver"],
    applies: ({ agent }) => ((agent.capabilities?.["input.attachments@1"]?.params as AttachmentParams | undefined)?.files ? undefined : "no ordinary files"),
    run: async ({ world, script }) => {
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const formats = (phone.snapshot(session).session.capabilities["input.attachments@1"] as AttachmentParams).file_formats;
      const file = { type: "attachment" as const, ref: "log-1", name: "error report.log", mime: formats?.[0] ?? "text/plain" };
      await phone.call("session/prompt", { session, input_id: "in-1", parts: [file] });
      equal(world.staged, [file.ref], "only this file was staged");
      const typed = lastPrompt(world, session);
      check(typed.includes(`${world.stagingDir}/${file.ref}`), "the staged path was typed");
      await script.deliver!(world, session);
      const message = phone.snapshot(session).items.find((i) => (i.body as UserMessageBody).input_id === "in-1")?.body as UserMessageBody | undefined;
      equal(message?.text, typed, "the path was delivered as text");
      equal(message?.attachments, [{ kind: "file", ref: file.ref, name: file.name, mime: file.mime }], "the file stayed linked");
      equal(phone.snapshot(session).inputs, [], "delivered");
    },
  }),

  define({
    card: "input.attachments@1",
    title: "an attachment the product cannot stage fails the input with attachment_unavailable before anything is typed",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      world.unstageable.add("gone-1");
      const typed = world.typed(session);
      // A file, or an image where the agent takes no other files.
      const takesFiles = (phone.snapshot(session).session.capabilities["input.attachments@1"] as { files?: boolean } | undefined)?.files !== false;
      const part: InputPart = takesFiles ? { type: "attachment", ref: "gone-1", name: "notes.pdf" } : { type: "image", ref: "gone-1", mime: "image/png", name: "screen.png" };
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts: [...text("look"), part] })) as InputReceipt;
      check(receipt.state === "sending" || receipt.state === "queued", `accepted: ${receipt.state}`);
      const events = world.notices.flatMap((n) => (n.kind === "event" && n.event.type === "input_updated" ? [(n.event as { input: PendingInput }).input] : [])).filter((i) => i.id === "in-1");
      equal([events.at(-1)?.state, events.at(-1)?.error?.name], ["failed", "attachment_unavailable"], "failed");
      equal(world.typed(session), typed, "nothing typed");
    },
  }),

  define({
    card: "input.attachments@1",
    title: "attachments stay within the card's parameters: no images or files when it says so, at most max_count, at most max_bytes each",
    needs: ["deliver", "endTurn"],
    run: async (ctx) => {
      const { script } = ctx;
      const declared = script.agent.capabilities?.["input.attachments@1"];
      check(declared !== undefined, "the card is declared");
      const narrow = defineAgent({
        ...script.agent,
        capabilities: { ...script.agent.capabilities, "input.attachments@1": { ...declared!, params: { images: false, files: true, max_bytes: 1024, max_count: 1 } } },
      });
      const world = ctx.world.another({ adapters: [narrow] });
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const typed = world.typed(session);
      const image = { type: "image" as const, ref: "i-1", mime: "image/png" };
      const file = (ref: string) => ({ type: "attachment" as const, ref, name: `${ref}.txt` });
      equal(await phone.fails("session/prompt", { session, input_id: "a", parts: [...text("x"), image] }), "invalid_params", "no images");
      equal(await phone.fails("session/prompt", { session, input_id: "b", parts: [...text("x"), file("f-1"), file("f-2")] }), "invalid_params", "more than max_count");
      equal([world.typed(session), world.staged], [typed, []], "nothing typed or staged");
      const receipt = (await phone.call("session/prompt", { session, input_id: "c", parts: [...text("x"), file("f-1")] })) as InputReceipt;
      equal(receipt.replayed, false, "one file is taken");
      // max_bytes: the staged file is measured before anything is typed.
      await script.deliver!(world, session);
      await script.endTurn!(world, session);
      world.files.set(`${world.stagingDir}/big-1`, new Uint8Array(2048));
      const before = world.typed(session);
      await phone.call("session/prompt", { session, input_id: "d", parts: [...text("y"), file("big-1")] });
      const events = world.notices.flatMap((n) => (n.kind === "event" && n.event.type === "input_updated" ? [(n.event as { input: PendingInput }).input] : [])).filter((i) => i.id === "d");
      equal([events.at(-1)?.state, events.at(-1)?.error?.name], ["failed", "attachment_unavailable"], "larger than max_bytes");
      equal(world.typed(session), before, "nothing typed");

      // Separate image and file formats and size limits (`image_formats`, `file_formats`, `image_max_bytes`, `file_max_bytes`).
      const split = defineAgent({
        ...script.agent,
        capabilities: {
          ...script.agent.capabilities,
          "input.attachments@1": {
            ...declared!,
            params: { images: true, files: true, image_formats: ["image/png"], image_max_bytes: 1024, file_formats: ["text/plain"], file_max_bytes: 4096, max_count: 2 },
          },
        },
      });
      const splitWorld = ctx.world.another({ adapters: [split] });
      const s2 = await script.start(splitWorld);
      const p2 = await splitWorld.connect("phone");
      await p2.subscribe(s2);
      const t2 = splitWorld.typed(s2);
      equal(
        await p2.fails("session/prompt", { session: s2, input_id: "bad-img", parts: [...text("x"), { type: "image", ref: "i-tiff", mime: "image/tiff" }] }),
        "invalid_params",
        "image format refused",
      );
      equal(
        await p2.fails("session/prompt", { session: s2, input_id: "bad-file", parts: [...text("x"), { type: "attachment", ref: "f-pdf", name: "a.pdf", mime: "application/pdf" }] }),
        "invalid_params",
        "file format refused",
      );
      equal(
        await p2.fails("session/prompt", { session: s2, input_id: "no-mime", parts: [...text("x"), { type: "attachment", ref: "f-nomime", name: "a.txt" }] }),
        "invalid_params",
        "missing file mime refused when file_formats set",
      );
      equal([splitWorld.typed(s2), splitWorld.staged], [t2, []], "nothing typed or staged on format mismatch");
      // A 2048-byte file exceeds image_max_bytes (1024) but fits file_max_bytes (4096).
      splitWorld.files.set(`${splitWorld.stagingDir}/ok-file`, new Uint8Array(2048));
      const okFile = (await p2.call("session/prompt", {
        session: s2,
        input_id: "ok-file",
        parts: [...text("x"), { type: "attachment", ref: "ok-file", name: "ok.txt", mime: "text/plain" }],
      })) as InputReceipt;
      equal(okFile.replayed, false, "file within file_max_bytes is taken");
      await script.deliver!(splitWorld, s2);
      await script.endTurn!(splitWorld, s2);
      // A 2048-byte image exceeds image_max_bytes (1024).
      splitWorld.files.set(`${splitWorld.stagingDir}/big-img`, new Uint8Array(2048));
      const beforeImg = splitWorld.typed(s2);
      await p2.call("session/prompt", { session: s2, input_id: "big-img", parts: [...text("y"), { type: "image", ref: "big-img", mime: "image/png" }] });
      const imgEvents = splitWorld.notices
        .flatMap((n) => (n.kind === "event" && n.event.type === "input_updated" ? [(n.event as { input: PendingInput }).input] : []))
        .filter((i) => i.id === "big-img");
      equal([imgEvents.at(-1)?.state, imgEvents.at(-1)?.error?.name], ["failed", "attachment_unavailable"], "image larger than image_max_bytes");
      equal(splitWorld.typed(s2), beforeImg, "nothing typed for oversized image");
    },
  }),

  define({
    card: "protocol",
    title: "file, image and attachment parts need their cards: without them the prompt is refused with capability_missing and nothing is typed",
    run: async (ctx) => {
      const { script } = ctx;
      const world = ctx.world.another({ adapters: [without(script.agent, ["input.mentions@1", "input.attachments@1"])] });
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const typed = world.typed(session);
      const parts: [InputPart, string][] = [
        [{ type: "file", path: "src/app.ts" }, "input.mentions@1"],
        [{ type: "image", ref: "upload-1", mime: "image/png" }, "input.attachments@1"],
        [{ type: "attachment", ref: "upload-2", name: "notes.pdf" }, "input.attachments@1"],
      ];
      for (const [part, card] of parts) {
        const answer = await phone.request("session/prompt", { session, input_id: `in-${part.type}`, parts: [...text("look"), part] });
        check(!answer.ok && answer.error.data?.name === "capability_missing" && answer.error.data.capability === card, `${part.type}: ${JSON.stringify(answer)}`);
      }
      equal(world.typed(session), typed, "nothing typed");
      equal(phone.snapshot(session).inputs, [], "nothing pending");
    },
  }),
];
