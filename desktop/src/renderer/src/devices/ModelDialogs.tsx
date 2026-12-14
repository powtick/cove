import { PROVIDER_EXAMPLES } from "@cove/backend/ops";
import { useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { validOther } from "../../../shared/model-forms";
import type { EditService, ModelRow, ProviderRow, ServiceError } from "../data/model-ops";
import { useT } from "../i18n";
import { blankModel, blankProvider, modelCheck, modelForm, type Provider, providerCheck, providerForm, toggleEffort } from "../shared";
import { Block, Field, FormFoot, FormHead, Segmented, Select, Switch, TextArea, TextField } from "../ui/Form";
import { type Ask, ConfirmDialog, Modal } from "../ui/Modal";
import { PROVIDER_AGENTS, profileOf, submitService } from "./providers";

/*
 * The model services' two forms (modules §4“Model Services”, desktop): a dialog `dialog-browse` wide, as tall as it needs; its
 * title at the top left (“Add Provider”“Add Model”, or the name being edited) and, adding a provider, the agent beside
 * it; a field a row, its name on the left; the multi-line boxes a whole row wide. Cancel and Add / Save at the lower
 * right, editing the red delete at the lower left, asked once. Enter in a one-line box is Add / Save; Esc or Cancel
 * drops what was not saved. The placeholders are DeepSeek's real lines, the ones the CLI's help shows (`ops/`).
 */

export type Editing = { kind: "provider"; provider: ProviderRow | null } | { kind: "model"; provider: ProviderRow; model: ModelRow | null };

interface FormProps {
  domain: string;
  off: boolean;
  providers: readonly ProviderRow[];
  onClose: () => void;
}

export function ModelDialog({ editing, finalFocus, ...props }: FormProps & { editing: Editing | null; finalFocus: () => HTMLElement | null }) {
  const t = useT();
  const label = editing?.kind === "model" ? (editing.model?.name ?? t("devices.models.addModel")) : (editing?.provider?.name ?? t("devices.models.addProvider"));
  return (
    <Modal open={editing !== null} onClose={props.onClose} label={label} className="h-fit w-dialog-browse max-w-full" finalFocus={finalFocus}>
      {editing?.kind === "provider" && <ProviderBody {...props} editing={editing.provider} />}
      {editing?.kind === "model" && <ModelBody {...props} provider={editing.provider} editing={editing.model} />}
    </Modal>
  );
}

function useSubmit({ domain, off, onClose }: FormProps) {
  const active = useRef(true);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ServiceError | null>(null);
  const [asking, setAsking] = useState<Ask | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (off) setAsking(null);
  }, [off]);
  const submit = (change: EditService) => {
    if (off || sending.current) return;
    sending.current = true;
    setBusy(true);
    setAsking(null);
    runDetached(
      "models.submit",
      submitService(domain, change).then((error) => {
        if (!active.current) return;
        sending.current = false;
        setBusy(false);
        if (error) setFailed(error);
        else onClose();
      }),
    );
  };
  return { failed, setFailed, asking, setAsking, submit, locked: off || busy };
}

function useNameError(failed: ServiceError | null) {
  const t = useT();
  if (failed === "name_taken") return t("devices.models.nameTaken");
  if (failed === "conflict" || failed === "unavailable") return t(`devices.models.${failed}`);
  return null;
}

function ProviderBody(props: FormProps & { editing: ProviderRow | null }) {
  const { editing, providers, onClose } = props;
  const id = editing?.id ?? null;
  const t = useT();
  const { failed, setFailed, asking, setAsking, submit, locked } = useSubmit(props);
  const nameError = useNameError(failed);
  const [form, setForm] = useState(() => (editing ? providerForm(editing) : blankProvider(PROVIDER_AGENTS[0] ?? "")));
  const first = useFocusFirst();
  const check = providerCheck(form, providers, id);
  const toml = profileOf(form.agent)?.format === "toml";
  const change = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setFailed(null);
  };
  const done = () => {
    if (!check.ready || failed === "name_taken" || failed === "conflict") return;
    submit({ kind: "provider", form, editing });
  };
  const n = providers.find((p) => p.id === id)?.models.length ?? 0;
  const ask = (p: Provider) =>
    setAsking({
      title: t("devices.models.removeProviderAsk", { name: p.name }),
      body: n === 0 ? t("devices.models.removeProviderKey") : t(n === 1 ? "devices.models.removeProviderStop1" : "devices.models.removeProviderStop", { n }),
      action: t("devices.models.removeOk"),
    });
  const configFailed = failed === "invalid_params" || (failed === "invalid_secret" && !toml);
  return (
    <div className="form-fields p-2" data-form="provider">
      <fieldset disabled={locked} className="contents">
        <FormHead title={editing ? editing.name : t("devices.models.addProvider")}>
          {editing ? (
            <span data-provider-agent="" className="shrink-0 text-small text-text2">
              {t(`agent.${form.agent}`)}
            </span>
          ) : (
            <Segmented
              value={form.agent as (typeof PROVIDER_AGENTS)[number]}
              options={PROVIDER_AGENTS}
              name={(a) => t(`agent.${a}`)}
              label={t("devices.models.agent")}
              onChange={(agent) => change({ ...blankProvider(agent), name: form.name })}
            />
          )}
        </FormHead>
        <Field label={t("devices.models.name")} error={nameError}>
          <TextField
            ref={first}
            label={t("devices.models.name")}
            value={form.name}
            // design-lint: allow H13 (the shared DeepSeek examples, states.md §4)
            placeholder={PROVIDER_EXAMPLES.name}
            invalid={check.nameTaken || !!nameError}
            onChange={(name) => change({ name })}
            onEnter={done}
          />
        </Field>
        <Block label={toml ? t("devices.models.toml") : t("devices.models.env")} error={configFailed ? t(failed === "invalid_params" ? "devices.models.unreadable" : "devices.models.badKey") : null}>
          <TextArea
            mono
            label={toml ? t("devices.models.toml") : t("devices.models.env")}
            value={form.config}
            // design-lint: allow H13 (the shared DeepSeek examples, states.md §4)
            placeholder={toml ? PROVIDER_EXAMPLES.toml : PROVIDER_EXAMPLES.env}
            rows={6}
            invalid={configFailed}
            onChange={(config) => change({ config })}
          />
        </Block>
        {toml && (
          <Field label={t("devices.models.key")} error={failed === "invalid_secret" ? t("devices.models.badKey") : null}>
            <TextField
              label={t("devices.models.key")}
              value={form.key}
              secret
              // design-lint: allow H13 (the shared example; editing, the stored key's last four)
              placeholder={editing?.key_last4 ? `…${editing.key_last4}` : PROVIDER_EXAMPLES.api_key}
              invalid={failed === "invalid_secret"}
              onChange={(key) => change({ key })}
              onEnter={done}
            />
          </Field>
        )}
      </fieldset>
      <FormFoot
        removeDisabled={locked}
        removeLabel={editing ? t("devices.models.removeProvider") : null}
        onRemove={() => editing && ask(editing)}
        ready={check.ready && !locked && failed !== "name_taken" && failed !== "conflict"}
        submit={t(editing ? "devices.models.save" : "devices.models.add")}
        onClose={onClose}
        onDone={done}
      />
      <ConfirmDialog
        ask={locked ? null : asking}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (editing) submit({ kind: "removeProvider", id: editing.id });
        }}
      />
    </div>
  );
}

function ModelBody(props: FormProps & { provider: ProviderRow; editing: ModelRow | null }) {
  const { provider, editing, providers, onClose } = props;
  const t = useT();
  const { failed, setFailed, asking, setAsking, submit, locked } = useSubmit(props);
  const nameError = useNameError(failed);
  const id = editing?.id ?? null;
  const providerId = provider.id;
  const [form, setForm] = useState(() => (editing ? modelForm(editing) : blankModel()));
  const first = useFocusFirst();
  const profile = profileOf(provider.agent);
  const badOther = failed === "invalid_params" || failed === "invalid_secret";
  const check = modelCheck(
    form,
    providers.find((p) => p.id === providerId),
    id,
  );
  const change = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setFailed(null);
  };
  const done = () => {
    if (!check.ready || failed === "name_taken" || failed === "conflict") return;
    if (!validOther(profile, form.other)) return setFailed("invalid_params");
    submit({ kind: "model", provider: providerId, form, editing });
  };
  return (
    <div className="form-fields p-2" data-form="model">
      <fieldset disabled={locked} className="contents">
        <FormHead title={editing ? editing.name : t("devices.models.addModel")} />
        <Field label={t("devices.models.modelName")} error={nameError}>
          <TextField
            ref={first}
            label={t("devices.models.modelName")}
            value={form.name}
            // design-lint: allow H13 (the shared DeepSeek examples, states.md §4)
            placeholder={PROVIDER_EXAMPLES.model.name}
            invalid={check.nameBad || !!nameError}
            onChange={(name) => change({ name })}
            onEnter={done}
          />
        </Field>
        <Field label={t("devices.models.context")}>
          <TextField
            label={t("devices.models.context")}
            value={form.context}
            numeric
            // design-lint: allow H13 (the shared DeepSeek examples, states.md §4)
            placeholder={String(PROVIDER_EXAMPLES.model.context_window)}
            invalid={check.contextBad}
            onChange={(context) => change({ context })}
            onEnter={done}
          />
        </Field>
        <Field label={t("devices.models.thinking")}>
          {/* biome-ignore lint/a11y/useSemanticElements: a row of toggles */}
          <div role="group" aria-label={t("devices.models.thinking")} className="flex flex-wrap gap-tight py-tight">
            {(profile?.efforts ?? []).map((e) => (
              <button
                key={e}
                type="button"
                aria-pressed={form.efforts.includes(e)}
                data-checked={form.efforts.includes(e) ? "" : undefined}
                onClick={() => change(toggleEffort(form, e, profile?.efforts ?? []))}
                className="option-box flex h-field items-center rounded-item px-1 text-small text-text outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
              >
                {e}
              </button>
            ))}
          </div>
        </Field>
        {form.effort !== null && (
          <Field label={t("devices.models.defaultEffort")}>
            <Select label={t("devices.models.defaultEffort")} value={form.effort} options={form.efforts} name={(e) => e} onChange={(effort) => change({ effort })} />
          </Field>
        )}
        <Field label={t("devices.models.image")}>
          <span className="flex flex-1 justify-end">
            <Switch checked={form.image} label={t("devices.models.image")} onChange={(image) => change({ image })} />
          </span>
        </Field>
        <Block label={t("devices.models.other")} error={badOther ? t("devices.models.unreadable") : null}>
          <TextArea
            mono
            label={t("devices.models.other")}
            value={form.other}
            // design-lint: allow H13 (the shared DeepSeek examples, states.md §4)
            placeholder={profile?.format === "toml" ? PROVIDER_EXAMPLES.toml_other : PROVIDER_EXAMPLES.env_other}
            rows={2}
            invalid={badOther}
            onChange={(other) => change({ other })}
          />
        </Block>
      </fieldset>
      <FormFoot
        removeDisabled={locked}
        removeLabel={editing ? t("devices.models.removeModel") : null}
        onRemove={() => editing && setAsking({ title: t("devices.models.removeModelAsk", { name: editing.name }), body: t("devices.models.removeModelStop"), action: t("devices.models.removeOk") })}
        ready={check.ready && !locked && failed !== "name_taken" && failed !== "conflict"}
        submit={t(editing ? "devices.models.save" : "devices.models.add")}
        onClose={onClose}
        onDone={done}
      />
      <ConfirmDialog
        ask={locked ? null : asking}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (editing) submit({ kind: "removeModel", provider: providerId, id: editing.id });
        }}
      />
    </div>
  );
}

/** The dialog opens with the cursor in its first box. */
function useFocusFirst() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return ref;
}
