/**
 * One Codex provider for every gateway.
 *
 * The upstream adapter registers each gateway under its own `model_providers` key, so Codex pins a
 * thread to the gateway that created it and rejects every later cross-vendor switch with
 * "Cannot change this thread's model provider". ALWith routes every gateway through one local
 * bridge, so one provider entry is enough: the routed model name (`gateway:<id>:<model>` for the
 * thread, `<id>/<model>` on the wire) already identifies the vendor.
 *
 * `_meta.codex.runtimeId` names that shared provider. This patch is the only place that has to
 * know about it, which keeps the next vendor upgrade to a version bump instead of a re-port.
 */
export function patchRuntimeRouting(source: string): string {
  if (source.includes("runtimeIdForGateway")) return source

  const replace = (before: string, after: string) => {
    if (source.split(before).length !== 2) throw new Error("Runtime routing patch anchor changed or duplicated")
    source = source.replace(before, after)
  }

  // 1. Accept and validate the shared runtime id from providers/set.
  replace(
    `  const catalogPath = config["model_catalog_json"];
  const catalogEntries = typeof catalogPath === "string" ? readCatalogFile(catalogPath) : new Map;
  return {
    id,
    models,`,
    `  const catalogPath = config["model_catalog_json"];
  const catalogEntries = typeof catalogPath === "string" ? readCatalogFile(catalogPath) : new Map;
  const rawRuntimeId = codex["runtimeId"];
  if (rawRuntimeId !== undefined && (typeof rawRuntimeId !== "string" || !/^[a-z0-9-]+$/.test(rawRuntimeId))) {
    throw RequestError.invalidParams({ runtimeId: rawRuntimeId }, "_meta.codex.runtimeId must match [a-z0-9-]+");
  }
  return {
    id,
    runtimeId: typeof rawRuntimeId === "string" ? rawRuntimeId : null,
    models,`
  )

  // 2. Remember it on the gateway.
  replace(
    `    this.gateways.set(hints.id, {
      id: hints.id,
      apiType,`,
    `    this.gateways.set(hints.id, {
      id: hints.id,
      runtimeId: hints.runtimeId ?? hints.id,
      apiType,`
  )

  // 3. Runtime helpers next to the gateway lookup they mirror.
  replace(
    `  gatewayIdFor(modelId) {
    return this.gatewayFor(modelId)?.id ?? null;
  }`,
    `  gatewayIdFor(modelId) {
    return this.gatewayFor(modelId)?.id ?? null;
  }
  runtimeIdForGateway(id) {
    return this.gateway(id)?.runtimeId ?? null;
  }
  runtimeIdFor(modelId) {
    const gateway = this.gatewayFor(modelId);
    if (gateway !== null)
      return gateway.runtimeId ?? null;
    // A routed selection can outlive the gateway's current catalog (a model was removed, renamed,
    // or the catalog is one refresh behind). Every gateway shares one runtime provider, so any
    // routed slug still resolves to that runtime instead of falling through to the native one.
    if (typeof modelId !== "string" || (!modelId.startsWith("gateway:") && !modelId.includes("/")))
      return null;
    for (const candidate of this.gateways.values())
      if (candidate.runtimeId)
        return candidate.runtimeId;
    return null;
  }
  hasRuntime(id) {
    if (typeof id !== "string" || id.length === 0) return false;
    for (const gateway of this.gateways.values())
      if (gateway.runtimeId === id) return true;
    return false;
  }
  routedThroughPeer(gateway) {
    return gateway !== null && gateway !== undefined && gateway.runtimeId !== gateway.id;
  }
  gatewayForRoutedSlug(slug) {
    if (typeof slug !== "string") return null;
    const slash = slug.indexOf("/");
    if (slash <= 0) return null;
    const gateway = this.gateway(slug.slice(0, slash));
    if (gateway === null) return null;
    const model = slug.slice(slash + 1);
    return gateway.models.some((entry) => entry.id === model) ? gateway.id : null;
  }
  // Threads written before the shared runtime carry the old wire spelling. Normalize on read so a
  // legacy thread resumes on the same route instead of being taken for a native ChatGPT model.
  normalizeRoutedModel(modelId) {
    if (typeof modelId !== "string" || modelId.startsWith("gateway:") || modelId.startsWith("native:"))
      return modelId;
    const gatewayId = this.gatewayForRoutedSlug(modelId);
    return gatewayId === null ? modelId : "gateway:" + gatewayId + ":" + modelId.slice(modelId.indexOf("/") + 1);
  }`
  )

  // 4. Register every gateway under the shared runtime provider.
  replace(
    `      model_providers: { ...existing, [gateway.id]: entry }`,
    `      model_providers: { ...existing, [gateway.runtimeId ?? gateway.id]: entry }`
  )

  // 5. Resume on the shared provider, whichever gateway the selected model belongs to.
  replace(
    `    if (catalog) {
      const model = typeof selection === "string" ? selection : persisted ? this.providerCatalog.selectionId(persisted.model, persisted.modelProvider) : null;
      if (typeof selection === "string")
        this.providerCatalog.upstreamModel(selection);
      const gatewayId = model === null ? null : this.providerCatalog.selectionProvider(model);
      return {
        catalog: true,
        ...model !== null ? { model: this.providerCatalog.nativeModel(model, true) } : {},
        gatewayId,
        modelProvider: persisted?.modelProvider ?? gatewayId ?? await this.getResumeModelProvider()
      };
    }`,
    `    if (catalog) {
      const persistedModel = persisted ? this.providerCatalog.normalizeRoutedModel(persisted.model) : null;
      const model = typeof selection === "string" ? selection : persistedModel;
      if (typeof selection === "string")
        this.providerCatalog.upstreamModel(selection);
      const gatewayId = model === null ? null : this.providerCatalog.selectionProvider(model);
      const runtimeId = gatewayId === null ? null : this.providerCatalog.runtimeIdForGateway(gatewayId) ?? gatewayId;
      return {
        catalog: true,
        ...model !== null ? { model: this.providerCatalog.nativeModel(model, true) } : {},
        gatewayId,
        modelProvider: runtimeId ?? persisted?.modelProvider ?? await this.getResumeModelProvider()
      };
    }`
  )

  replace(
    `      const model = this.providerCatalog.upstreamModel(selection);
      const gatewayId = this.providerCatalog.gatewayIdFor(selection);
      return {
        model,
        gatewayId,
        modelProvider: gatewayId ?? await this.getResumeModelProvider()
      };`,
    `      const model = this.providerCatalog.upstreamModel(selection);
      const gatewayId = this.providerCatalog.gatewayIdFor(selection);
      return {
        model,
        gatewayId,
        modelProvider: gatewayId === null ? await this.getResumeModelProvider() : this.providerCatalog.runtimeIdForGateway(gatewayId) ?? gatewayId
      };`
  )

  // 7. A thread already on the shared runtime keeps it, including the gateway read back out of the
  //    routed model. A thread pinned to a gateway id is migrated to the shared runtime here.
  replace(
    `    if (persisted && this.providerCatalog.active) {
      const thread = persisted;
      if (this.providerCatalog.hasGateway(thread.modelProvider)) {
        return {
          ...thread.model ? { model: thread.model } : {},
          gatewayId: thread.modelProvider,
          modelProvider: thread.modelProvider
        };
      }`,
    `    if (persisted && this.providerCatalog.active) {
      const thread = persisted;
      const threadModel = this.providerCatalog.normalizeRoutedModel(thread.model);
      if (this.providerCatalog.hasRuntime(thread.modelProvider)) {
        return {
          ...threadModel ? { model: threadModel } : {},
          gatewayId: this.providerCatalog.selectionProvider(threadModel),
          modelProvider: thread.modelProvider
        };
      }
      if (this.providerCatalog.hasGateway(thread.modelProvider)) {
        return {
          ...threadModel ? { model: threadModel } : {},
          gatewayId: thread.modelProvider,
          modelProvider: this.providerCatalog.runtimeIdForGateway(thread.modelProvider) ?? thread.modelProvider
        };
      }`
  )

  // 8. A gateway added or removed after a chat was created changes that chat's routed catalog. The
  //    session config is built when the chat opens, so rebuild it (resume keeps the current model).
  //    Only a structural change triggers this; a catalog refresh must not disturb open chats.
  replace(
    `      const affected = [...this.sessions.values()].filter((session) => {
        const id = previous.hasGateway(session.authProvider) ? session.authProvider : null;
        return id !== null && previous.gateway(id) !== next.gateway(id);
      });`,
    `      const gatewayAdded = [...next.gateways.keys()].some((id) => previous.gateway(id) === null);
      const gatewayRemoved = [...previous.gateways.keys()].some((id) => next.gateway(id) === null);
      const affected = [...this.sessions.values()].filter((session) => {
        if ((gatewayAdded || gatewayRemoved) && previous.hasRuntime(session.authProvider))
          return true;
        const id = previous.hasGateway(session.authProvider) ? session.authProvider : null;
        return id !== null && previous.gateway(id) !== next.gateway(id);
      });`
  )

  // 9. Compare runtimes, not gateways, when deciding whether a provider change is needed.
  replace(
    `  async rebindSessionProvider(session, model, force = false, rollbackRouting = this.codexAcpClient.providerCatalog) {
    const target = this.codexAcpClient.providerCatalog.gatewayIdFor(model);
    const current = this.codexAcpClient.providerCatalog.hasGateway(session.authProvider) ? session.authProvider : null;`,
    `  async rebindSessionProvider(session, model, force = false, rollbackRouting = this.codexAcpClient.providerCatalog) {
    const target = this.codexAcpClient.providerCatalog.runtimeIdFor(model) ?? this.codexAcpClient.providerCatalog.gatewayIdFor(model);
    const current = this.codexAcpClient.providerCatalog.hasRuntime(session.authProvider)
      ? session.authProvider
      : this.codexAcpClient.providerCatalog.hasGateway(session.authProvider)
        ? this.codexAcpClient.providerCatalog.runtimeIdForGateway(session.authProvider) ?? session.authProvider
        : null;`
  )

  return source
}