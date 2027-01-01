const readingOriginKey = "miniflux.readingOrigin";

function readReadingOrigin() {
    try {
        const origin = JSON.parse(sessionStorage.getItem(readingOriginKey));
        if (origin?.destination === location.href && typeof origin.list === "string" &&
            new URL(origin.list).origin === location.origin && Number.isFinite(origin.scroll) && origin.scroll >= 0) {
            return origin;
        }
    } catch {
        return null;
    }
    return null;
}

function rememberReadingOrigin(link) {
    if (link.origin !== location.origin) return;

    let origin;
    if (link.matches(".items .entry-item .item-title a")) {
        origin = { list: location.href, scroll: window.scrollY };
    } else if (link.matches(".reader-bar a[data-page], .reader-bar [data-reader-back]")) {
        origin = readReadingOrigin();
    }
    if (link.matches("[data-reader-link]")) {
        origin = link.matches(".next-article") ? readReadingOrigin() : {list:location.href,scroll:window.scrollY};
    }
    const reader = window.Studio;
    if (reader?.cached && link.matches(".item-title a, [data-reader-link], .reader-bar a[data-page]")) {
        const url = new URL(link.href);
        const id = Number(url.pathname.match(/\/entry\/(\d+)$/)?.[1]);
        if (reader.cached.has(id) && navigator.serviceWorker?.controller && !reader.pref("external",false) &&
            !reader.hasMedia?.(id) && !document.body.dataset.markAsReadOnView?.includes("true")) {
            url.searchParams.set("local","1");
            link.href = url.href;
        }
        if (origin && !origin.order) {
            origin.order = Array.from(document.querySelectorAll(".items .item-title a, .passages a"), a => ({
                href:a.href,title:a.textContent.trim(),id:Number(new URL(a.href).pathname.match(/\/entry\/(\d+)$/)?.[1])
            }));
        }
    }
    if (!origin) return;

    try {
        sessionStorage.setItem(readingOriginKey, JSON.stringify({ ...origin, destination: link.href }));
    } catch {
        return;
    }
}

function initializeReadingNavigation() {
    const origin = readReadingOrigin();
    const back = document.querySelector(".reader-bar [data-reader-back]");
    if (back && origin) {
        back.href = origin.list;
        return;
    }

    try {
        sessionStorage.removeItem(readingOriginKey);
    } catch {
        return;
    }
    if (origin && origin.list === location.href) {
        const restore = () => window.scrollTo(0,origin.scroll);
        if (document.readyState === "complete") restore();
        else window.addEventListener("pageshow", restore, {once:true});
    }
}

document.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a");
    if (link && !link.target) rememberReadingOrigin(link);
}, true);

if (!document.body?.hasAttribute("data-offline-base")) initializeReadingNavigation();
