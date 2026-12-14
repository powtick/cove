// expect: H5=0 H6=0 H9=0 H13=0 H14=0 H15=0   正对照：电脑端渲染进程脚本
import { t } from "./i18n.js";
const row = document.querySelector(".row");
/* motion: Question card / permission card appearing */
row.style.transition = "transform var(--duration-base) var(--ease-out)";
row.style.transition = "none";
search.placeholder = t("search");
const re = /"/g; // 正则里的引号不打乱扫描
const tpl = `<i title="${t("search")}">${re.source}</i>`; // 模板串后面的中文注释
const frame = "#000"; // lint:frame 开发面板外框
const list = `<ul>${[1].map((/** @type {any} */ n) => `<li>${n}</li>`).join("")}</ul>`;
// 模板串 ${} 里的注释（JSDoc 类型标注）不打乱扫描：之后的中文注释仍是注释
const after = "a's";
/* 引号成对以后的注释 */
