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
        window.addEventListener("pageshow", () => window.scrollTo(0, origin.scroll), { once: true });
    }
}

document.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a");
    if (link && !link.target) rememberReadingOrigin(link);
}, true);

initializeReadingNavigation();
