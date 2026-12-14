// expect: H5=1 H6=6 H9=0 H13=1 H14=1   反对照：电脑端渲染进程脚本
const row = document.querySelector(".row");
row.style.transition = "transform 200ms ease-out";
row.style.background = "rgba(0, 0, 0, 0.4)";
// motion: Selecting a session
row.style.transitionDuration = "var(--duration-fast)";
row.style.animation = "rise 1s ease-in";
search.placeholder = "搜一下";
