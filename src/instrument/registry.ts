import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  STRICT_PLUGIN_ID_RE,
  STRICT_PRESET_ID_RE,
  type PublicInstrumentPresetEntry,
  type RawVst3PresetEntry,
  type Vst3PluginClassInfo,
} from "./types.js";

export interface StoredPresetMapping {
  preset_id: string;
  plugin_id: string;
  name: string;
  remote_preset_path: string;
}

interface RegistryFileData {
  schema: "piapro-instrument-registry/v1";
  updated_at: string;
  plugins: Record<string, Vst3PluginClassInfo>;
  presets: Record<string, StoredPresetMapping>;
}

export class InstrumentRegistryStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "instrument-registry.json");
  }

  private load(): RegistryFileData {
    if (!fs.existsSync(this.filePath)) {
      return {
        schema: "piapro-instrument-registry/v1",
        updated_at: new Date().toISOString(),
        plugins: {},
        presets: {},
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as RegistryFileData;
      if (parsed && parsed.schema === "piapro-instrument-registry/v1" && parsed.plugins && parsed.presets) {
        return parsed;
      }
    } catch {
      // Corrupt registry -> reset fail-closed (no plugins registered)
    }
    return {
      schema: "piapro-instrument-registry/v1",
      updated_at: new Date().toISOString(),
      plugins: {},
      presets: {},
    };
  }

  private save(data: RegistryFileData): void {
    data.updated_at = new Date().toISOString();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp_${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  updatePlugins(discovered: Vst3PluginClassInfo[]): void {
    const data = this.load();
    const nextPlugins: Record<string, Vst3PluginClassInfo> = {};
    for (const p of discovered) {
      if (STRICT_PLUGIN_ID_RE.test(p.plugin_id)) {
        nextPlugins[p.plugin_id.toUpperCase()] = {
          ...p,
          plugin_id: p.plugin_id.toUpperCase(),
        };
      }
    }
    data.plugins = nextPlugins;
    this.save(data);
  }

  upsertSinglePlugin(plugin: Vst3PluginClassInfo): void {
    if (!STRICT_PLUGIN_ID_RE.test(plugin.plugin_id)) return;
    const data = this.load();
    const id = plugin.plugin_id.toUpperCase();
    data.plugins[id] = { ...plugin, plugin_id: id };
    this.save(data);
  }

  getPlugin(pluginId: string): Vst3PluginClassInfo | null {
    if (!STRICT_PLUGIN_ID_RE.test(pluginId)) return null;
    const data = this.load();
    return data.plugins[pluginId.toUpperCase()] ?? null;
  }

  registerPresets(pluginId: string, rawPresets: RawVst3PresetEntry[]): PublicInstrumentPresetEntry[] {
    const normPluginId = pluginId.toUpperCase();
    const data = this.load();
    const out: PublicInstrumentPresetEntry[] = [];

    for (const rp of rawPresets) {
      if (rp.source === "vstpreset_file" && typeof rp.preset_path === "string" && rp.preset_path.length > 0) {
        const hash = crypto
          .createHash("sha256")
          .update(`${normPluginId}:${rp.preset_path}`, "utf8")
          .digest("hex")
          .slice(0, 16);
        const presetId = `preset_${hash}`;
        data.presets[presetId] = {
          preset_id: presetId,
          plugin_id: normPluginId,
          name: rp.name,
          remote_preset_path: rp.preset_path,
        };
        out.push({
          preset_id: presetId,
          source: "vstpreset_file",
          name: rp.name,
        });
      } else {
        out.push({
          source: "program_list",
          name: rp.name,
          program_list_id: rp.program_list_id ?? null,
          program_index: rp.program_index ?? null,
        });
      }
    }
    this.save(data);
    return out;
  }

  resolvePresetPath(pluginId: string, presetId: string): StoredPresetMapping | null {
    if (!STRICT_PLUGIN_ID_RE.test(pluginId) || !STRICT_PRESET_ID_RE.test(presetId)) return null;
    const data = this.load();
    const entry = data.presets[presetId];
    if (!entry || entry.plugin_id !== pluginId.toUpperCase()) return null;
    return entry;
  }
}
