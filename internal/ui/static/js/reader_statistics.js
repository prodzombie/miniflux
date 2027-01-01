// SPDX-License-Identifier: Apache-2.0
;(() => {
    "use strict";
    const S = globalThis.Studio;
    if (!S?.ready) return;
    const {el,t} = S;
    let batch, words, ticks = 0, completed = false;
    const tracking = () => S.pref("tracking",false) === true;
    function flush() {
        const sample = batch;
        batch = undefined;
        if (sample && tracking()) S.write("activity",sample).catch(S.warn);
    }
    S.record = (id,now,finish) => {
        if (!tracking()) {
            ticks = 0;
            batch = undefined;
            return;
        }
        if (++ticks % 2) return;
        words ??= S.article.textContent.trim().split(/\s+/).length;
        if (batch && (now-Date.parse(batch.at)>15000 || Math.floor(now/3600000)!==Math.floor(Date.parse(batch.at)/3600000))) flush();
        batch ??= {id,words,at:new Date(now).toISOString(),seconds:0,completed:false};
        batch.seconds++;
        if (finish && !completed && ticks>=10) {
            batch.completed = completed = true;
        }
        if (batch.completed || batch.seconds>=10) flush();
    };
    window.addEventListener("pagehide",flush);
    document.addEventListener("visibilitychange",() => { if (document.hidden) flush(); });

    const duration = seconds => [Math.floor(seconds/3600)+" h",Math.floor(seconds/60)%60+" min",seconds%60+" s"]
        .filter((_,i) => i>0 || seconds>=3600).join(" ");
    function stats(rows) {
        const finished = new Map(), days = new Map(), feeds = new Map(), categories = new Map();
        let total = 0;
        for (const r of rows) {
            total += r.seconds;
            if (r.completed) finished.set(r.entry_id,r);
            for (const [map,key] of [[days,r.day],[feeds,r.feed],[categories,r.category]]) {
                if (key) map.set(key,(map.get(key)||0)+r.seconds);
            }
        }
        return {total,finished,days,feeds,categories};
    }
    S.stats = stats;
    const trigger = document.querySelector("[data-statistics]");
    if (!trigger) return;
    trigger.onclick = async () => {
        trigger.closest("details").open = false;
        const enabled = el("input",{type:"checkbox",checked:tracking()});
        enabled.onchange = () => S.prefer("tracking",enabled.checked);
        const period = el("select",{"aria-label":t("Period","Periodo")});
        const result = el("div",{class:"reading-stats","aria-live":"polite"});
        S.show(trigger.textContent,el("label",{},enabled," ",t("Record reading time","Registra il tempo di lettura")),period,result);
        async function render() {
            const selected = period.value;
            const readings = await S.api("stats?period="+selected);
            if (selected !== period.value) return;
            const {total,finished,days,feeds,categories} = stats(readings);
            const count = [...finished.values()].reduce((n,r) => n+(r.words||0),0);
            const line = (name,value) => el("div",{class:"sr-actions"},name,el("strong",{},value));
            result.replaceChildren(line(t("Reading time","Tempo di lettura"),duration(total)),
                line(t("Finished","Articoli completati"),finished.size),
                line(t("Words read","Parole lette"),count.toLocaleString()),
                line(t("Active days","Giorni di lettura"),days.size));
            for (const [name,map] of [[t("Sources","Fonti"),feeds],[t("Categories","Categorie"),categories],[t("Daily activity","Letture per giorno"),days]]) {
                if (!map.size) continue;
                result.append(el("h3",{},name));
                const ranked = [...map].sort((a,b) => map===days ? b[0].localeCompare(a[0]) : b[1]-a[1]);
                const max = Math.max(...map.values());
                for (const [key,value] of ranked) result.append(line(key,duration(value)),el("progress",{max,value,"aria-label":key}));
            }
        }
        try {
            const today = new Date().toLocaleDateString("sv-SE",{timeZone:document.body.dataset.studioZone || "UTC"}).slice(0,7);
            const months = [today,...await S.api("periods")];
            for (const p of new Set([...months,...months.map(m=>m.slice(0,4))].sort().reverse())) period.append(el("option",{value:p},p));
            period.value = today;
            period.onchange = () => render().catch(S.warn);
            await render();
        } catch (error) { S.warn(error); }
    };
})();
