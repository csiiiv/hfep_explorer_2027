(() => {
  const ROUTES = [
    { path: "/explorer", aliases: ["/", "/explorer"], external: false, match: (btn) => btn.textContent.trim().toLowerCase() === "explorer" },
    { path: "/pending", aliases: ["/pending"], external: false, match: (btn) => btn.textContent.trim().toLowerCase().startsWith("pending") },
    { path: "/sheets", aliases: ["/sheets", "/sheets-explorer"], external: false, match: (btn) => btn.textContent.trim().toLowerCase() === "sheets" },
    { path: "/senate-insertions", aliases: ["/senate-insertions", "/insertions"], external: false, match: (btn) => btn.textContent.trim() === "Senate Insertions" },
    { path: "/statistics", aliases: ["/statistics", "/stats"], external: false, match: (btn) => btn.textContent.trim().toLowerCase() === "statistics" },
    { path: "/data-coverage", aliases: ["/data-coverage", "/coverage"], external: true, match: (btn) => btn.hasAttribute("data-hfep-coverage-tab") },
    { path: "/movements", aliases: ["/movements"], external: true, match: (btn) => btn.hasAttribute("data-hfep-movements-tab") },
    { path: "/flags", aliases: ["/flags", "/flag-overview"], external: true, match: (btn) => btn.hasAttribute("data-hfep-flags-tab") },
    { path: "/regions", aliases: ["/regions", "/regional-distribution"], external: true, match: (btn) => btn.hasAttribute("data-hfep-regions-tab") },
    // Proponents tab hidden for now
    // { path: "/proponents", aliases: ["/proponents", "/proponents-explorer"], external: true, match: (btn) => btn.hasAttribute("data-hfep-proponents-tab") },
    { path: "/about", aliases: ["/about"], external: false, match: (btn) => btn.textContent.trim().toLowerCase() === "about" },
  ];

  function normalizePath(p) {
    const clean = (p || "/").replace(/\/+$/, "").toLowerCase();
    return clean === "" ? "/" : clean;
  }

  function findRouteByPath(pathname) {
    const norm = normalizePath(pathname);
    return ROUTES.find((r) => r.aliases.includes(norm)) || null;
  }

  function findRouteByButton(btn) {
    return ROUTES.find((r) => r.match(btn)) || null;
  }

  // Capture the initial URL BEFORE React's module script can overwrite it via replaceState
  const INITIAL_PATH = normalizePath(window.location.pathname);
  const INITIAL_ROUTE = findRouteByPath(INITIAL_PATH);
  let activeExternalPath = INITIAL_ROUTE && INITIAL_ROUTE.external ? INITIAL_ROUTE.path : null;
  let initialApplied = false;
  let suppressPush = false;

  // Guard history.replaceState so React's explorer effect doesn't clobber /movements or /data-coverage
  const origReplaceState = window.history.replaceState.bind(window.history);
  window.history.replaceState = function (state, title, url) {
    if (activeExternalPath && state && typeof state === "object" && state.tab === "explorer") {
      return;
    }
    return origReplaceState(state, title, url);
  };

  function applyPathToTabs(pathname) {
    const navTabs = document.querySelector(".topbar .nav-tabs");
    if (!navTabs) return false;
    const buttons = Array.from(navTabs.querySelectorAll(".nav-tab"));
    const hasCoverage = buttons.some((b) => b.hasAttribute("data-hfep-coverage-tab"));
    const hasMovements = buttons.some((b) => b.hasAttribute("data-hfep-movements-tab"));
    const hasFlags = buttons.some((b) => b.hasAttribute("data-hfep-flags-tab"));
    const hasRegions = buttons.some((b) => b.hasAttribute("data-hfep-regions-tab"));
    // Proponents tab is hidden; do not require it before routing.
    if (!hasCoverage || !hasMovements || !hasFlags || !hasRegions) return false;

    const route = findRouteByPath(pathname);
    if (!route) return true;
    const targetBtn = buttons.find((b) => route.match(b));
    if (!targetBtn) return false;

    activeExternalPath = route.external ? route.path : null;

    if (!targetBtn.classList.contains("active")) {
      suppressPush = true;
      targetBtn.click();
      suppressPush = false;
    }
    if (route.external && normalizePath(window.location.pathname) !== route.path) {
      origReplaceState({ path: route.path }, "", route.path);
    }
    return true;
  }

  function wireNavClicks() {
    const navTabs = document.querySelector(".topbar .nav-tabs");
    if (!navTabs || navTabs.hasAttribute("data-hfep-router-wired")) return;
    navTabs.setAttribute("data-hfep-router-wired", "true");

    navTabs.addEventListener(
      "click",
      (e) => {
        if (suppressPush) return;
        const btn = e.target.closest(".nav-tab");
        if (!btn) return;
        const route = findRouteByButton(btn);
        if (!route) return;
        activeExternalPath = route.external ? route.path : null;
        if (normalizePath(window.location.pathname) !== route.path) {
          window.history.pushState({ path: route.path }, "", route.path);
        }
      },
      true
    );
  }

  function tick() {
    wireNavClicks();
    if (!initialApplied) {
      if (applyPathToTabs(INITIAL_PATH)) {
        initialApplied = true;
      }
    }
  }

  window.addEventListener("popstate", () => {
    applyPathToTabs(window.location.pathname);
  });

  const observer = new MutationObserver(() => tick());

  function start() {
    const root = document.getElementById("root") || document.body;
    observer.observe(root, { childList: true, subtree: true });
    tick();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
