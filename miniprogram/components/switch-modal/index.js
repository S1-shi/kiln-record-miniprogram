const ui = require("../../utils/ui");

const RUNNING_OPTIONS = [
  { label: "转料新产品", value: "switch" },
  { label: "停炉结束当前批次", value: "stop" },
];
const STOPPED_OPTIONS = [{ label: "开炉生产", value: "start" }];

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    visible: { type: Boolean, value: false },
    furnace: { type: Object, value: {} },
    products: { type: Array, value: [] },
    disabled: { type: Boolean, value: false },
  },
  data: {
    actionType: "switch",
    newProduct: "",
    detail: "",
    actionOptions: RUNNING_OPTIONS,
  },
  observers: {
    "visible, furnace"(val, furnace) {
      if (val) {
        const isRunning = Boolean(furnace && furnace.status === "running");
        this.setData({
          actionType: isRunning ? "switch" : "start",
          actionOptions: isRunning ? RUNNING_OPTIONS : STOPPED_OPTIONS,
          newProduct: "",
          detail: "",
        });
      }
    },
  },
  methods: {
    noop() {},
    onClose() {
      this.triggerEvent("close");
    },
    onActionChange(e) {
      this.setData({ actionType: e.detail.value });
    },
    onPickProduct(e) {
      this.setData({ newProduct: e.detail.value });
    },
    onInputProduct(e) {
      this.setData({ newProduct: e.detail.value });
    },
    onInputDetail(e) {
      this.setData({ detail: e.detail.value });
    },
    onConfirm() {
      if (this.properties.disabled) return;
      const { actionType, newProduct, detail } = this.data;
      if (actionType !== "stop" && !newProduct.trim()) {
        ui.toast("请选择或输入新产品型号");
        return;
      }
      this.triggerEvent("confirm", {
        furnaceCode: this.properties.furnace.furnaceCode,
        actionType,
        newProduct: newProduct.trim(),
        detail: detail.trim(),
      });
    },
  },
});
