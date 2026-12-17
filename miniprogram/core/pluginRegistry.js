const STORAGE_KEY = "kiln_plugin_overrides_v1";

/**
 * 插件注册中心：
 * 统一管理记录插件的上下文声明、报表视图、动态流分类与看板快捷入口，支持热插拔与本地持久化。
 */
class PluginRegistry {
  constructor() {
    this.plugins = new Map();
    this.overrides = {};
    this.loaded = false;
    this.cloud = false;
  }

  configureForCloud(isCloud) {
    this.cloud = isCloud;
    this.loaded = isCloud;
    this.overrides = {};
  }

  applyCloudOverrides(overrides) {
    if (this.cloud && overrides) this.overrides = { ...overrides };
  }

  _ensureOverridesLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (typeof wx !== "undefined" && wx.getStorageSync) {
        this.overrides = wx.getStorageSync(STORAGE_KEY) || {};
      }
    } catch (_) {
      this.overrides = {};
    }
  }

  _saveOverrides() {
    try {
      if (typeof wx !== "undefined" && wx.setStorageSync) {
        wx.setStorageSync(STORAGE_KEY, this.overrides);
      }
    } catch (_) {
      // 非小程序环境忽略持久化
    }
  }

  register(plugin) {
    if (!plugin || !plugin.id) {
      throw new Error("插件必须包含唯一的 id");
    }
    this.plugins.set(plugin.id, {
      order: 100,
      defaultEnabled: true,
      required: false,
      collection: "",
      needsFurnace: true,
      needsProduct: false,
      productRequired: false,
      needsShift: true,
      needsLeader: false,
      quickAction: null,
      feedAction: null,
      activityCategory: null,
      reportTabs: [],
      buildActivities: null,
      extractRecordHints: null,
      ...plugin,
    });
    return this;
  }

  isEnabled(id) {
    this._ensureOverridesLoaded();
    const plugin = this.plugins.get(id);
    if (!plugin) return false;
    if (plugin.required) return true;
    if (typeof this.overrides[id] === "boolean") {
      return this.overrides[id];
    }
    return plugin.defaultEnabled !== false;
  }

  getOverride(id) {
    this._ensureOverridesLoaded();
    return this.overrides[id];
  }

  setEnabled(id, enabled) {
    this._ensureOverridesLoaded();
    const plugin = this.plugins.get(id);
    if (this.cloud || !plugin || plugin.required) return false;
    this.overrides[id] = Boolean(enabled);
    this._saveOverrides();
    return true;
  }

  listAll() {
    this._ensureOverridesLoaded();
    return Array.from(this.plugins.values())
      .sort((a, b) => a.order - b.order)
      .map((p) => ({
        ...p,
        enabled: this.isEnabled(p.id),
      }));
  }

  listEnabled() {
    return this.listAll().filter((p) => p.enabled);
  }

  get(id) {
    const plugin = this.plugins.get(id);
    if (!plugin) return null;
    return { ...plugin, enabled: this.isEnabled(id) };
  }

  listReportTabs() {
    const tabs = [];
    this.listEnabled().forEach((plugin) => {
      (plugin.reportTabs || []).forEach((tab) => {
        tabs.push({ ...tab, pluginId: plugin.id });
      });
    });
    return tabs.sort((a, b) => (a.order || 100) - (b.order || 100));
  }

  listActivityCategories() {
    return this.listEnabled()
      .filter((p) => p.activityCategory && p.activityCategory.value)
      .sort((a, b) => (a.activityCategory.order || a.order) - (b.activityCategory.order || b.order))
      .map((p) => ({
        label: p.activityCategory.label,
        value: p.activityCategory.value,
      }));
  }

  listFurnaceQuickActions() {
    return this.listEnabled()
      .filter((p) => p.quickAction && p.quickAction.label)
      .sort((a, b) => (a.quickAction.order || a.order) - (b.quickAction.order || b.order))
      .map((p) => ({
        pluginId: p.id,
        label: p.quickAction.label,
        primary: Boolean(p.quickAction.primary),
      }));
  }

  getPrimaryFeedAction() {
    const hit = this.listEnabled().find((p) => p.feedAction && p.feedAction.label);
    return hit ? { pluginId: hit.id, label: hit.feedAction.label } : null;
  }
}

module.exports = new PluginRegistry();
