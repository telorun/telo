import type { ManifestSource } from "@telorun/analyzer";
import type { ModuleWrites } from "../components/module-writes";
import {
  addImportViaAst,
  classifyImport,
  createManifestSources,
  noopAdapter,
  removeImportViaAst,
  upgradeImportViaAst,
} from "../loader";
import type { AppSettings, Workspace } from "../model";

export interface ImportOps {
  handleAddImport(source: string, alias: string): Promise<void>;
  handleRemoveImport(name: string): Promise<void>;
  handleUpgradeImport(name: string, newSource: string): Promise<void>;
  handleUpgradeAllImports(updates: { name: string; newSource: string }[]): Promise<void>;
  upgradeModuleImports(plan: ModuleImportUpgrades[]): Promise<void>;
}

/** The import upgrades to write into one module file. */
export interface ModuleImportUpgrades {
  filePath: string;
  upgrades: { name: string; newSource: string }[];
}

export interface UseImportOpsParams {
  activeModulePath: string | null;
  settings: AppSettings;
  manifestAdapterRef: React.RefObject<ManifestSource | null>;
  /** The editor's one ordered path for module writes. */
  writes: ModuleWrites;
}

/** The import-authoring handlers for the active module — add, remove, upgrade
 *  one, upgrade many. Each runs an AST mutation on the workspace as the writes
 *  before it left it, and saves the module. */
export function useImportOps({
  activeModulePath,
  settings,
  manifestAdapterRef,
  writes,
}: UseImportOpsParams): ImportOps {
  // Runs `mutate` against the active module and saves it. A no-op when no
  // module is active. The mutation receives the manifest adapter and the
  // registry adapters so it can resolve newly-referenced imports against the
  // configured registries.
  async function applyToActiveModule(
    mutate: (
      workspace: Workspace,
      modulePath: string,
      manifestAdapter: ManifestSource,
      manifestSources: ManifestSource[],
    ) => Promise<Workspace>,
  ): Promise<void> {
    if (!activeModulePath) return;
    const modulePath = activeModulePath;
    const adapter = manifestAdapterRef.current ?? noopAdapter;
    await writes.edit(modulePath, (current) =>
      mutate(current, modulePath, adapter, createManifestSources(settings)),
    );
  }

  async function handleAddImport(source: string, alias: string) {
    await applyToActiveModule((ws, path, adapter, registry) =>
      addImportViaAst(
        ws,
        path,
        { name: alias, source, importKind: classifyImport(source) },
        adapter,
        registry,
      ),
    );
  }

  async function handleRemoveImport(name: string) {
    await applyToActiveModule((ws, path, adapter, registry) =>
      removeImportViaAst(ws, path, name, adapter, registry),
    );
  }

  async function handleUpgradeImport(name: string, newSource: string) {
    await applyToActiveModule((ws, path, adapter, registry) =>
      upgradeImportViaAst(ws, path, name, newSource, adapter, registry),
    );
  }

  async function handleUpgradeAllImports(updates: { name: string; newSource: string }[]) {
    if (updates.length === 0) return;
    await applyToActiveModule(async (ws, path, adapter, registry) => {
      let workspace = ws;
      for (const { name, newSource } of updates) {
        workspace = await upgradeImportViaAst(workspace, path, name, newSource, adapter, registry);
      }
      return workspace;
    });
  }

  // Each module is written in turn, threading the workspace through, so a
  // module's own save sees every earlier module's upgrade already applied.
  async function upgradeModuleImports(plan: ModuleImportUpgrades[]) {
    const adapter = manifestAdapterRef.current ?? noopAdapter;
    const registry = createManifestSources(settings);
    await writes.run(async (base) => {
      let workspace = base;
      for (const { filePath, upgrades } of plan) {
        if (upgrades.length === 0) continue;
        const before = workspace;
        for (const { name, newSource } of upgrades) {
          workspace = await upgradeImportViaAst(workspace, filePath, name, newSource, adapter, registry);
        }
        workspace = await writes.persist(workspace, filePath, { before });
      }
      return workspace;
    });
  }

  return {
    handleAddImport,
    handleRemoveImport,
    handleUpgradeImport,
    handleUpgradeAllImports,
    upgradeModuleImports,
  };
}
