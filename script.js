const $ = (s) => document.querySelector(s);
const KEY = "tripwise";
const state = { place: null, results: [], acts: [], budget: 0, theme: "light" };

// Storage: fall back to defaults if the saved data is corrupted
try {
    const saved = JSON.parse(localStorage.getItem(KEY)) || {};
    if (Array.isArray(saved.acts)) state.acts = saved.acts.filter((a) => a && a.uid && a.date);
    state.budget = Number(saved.budget) || 0;
    state.theme = saved.theme === "dark" ? "dark" : "light";
    if (saved.place?.timezone) state.place = saved.place;
} catch {
    $("#status").textContent = "Saved data was unreadable, so TripWise started fresh.";
}

function save() {
    const { place, acts, budget, theme } = state;
    try {
        localStorage.setItem(KEY, JSON.stringify({ place, acts, budget, theme }));
    } catch {
        $("#status").textContent = "Could not save in this browser.";
    }
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

async function getJSON(url, signal) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    return res.json();
}

function showError(el, message, retry) {
    el.textContent = message + " ";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = "Retry";
    btn.addEventListener("click", retry);
    el.append(btn);
}

// Search (debounced, older requests are cancelled)
let timer, controller;

async function search() {
    clearTimeout(timer);
    controller?.abort();
    controller = new AbortController();
    const q = $("#city-input").value.trim();
    $("#results").innerHTML = "";
    if (q.length < 2) {
        $("#status").textContent = "Type at least two characters.";
        return;
    }
    $("#status").textContent = "Searching destinations...";
    try {
        const data = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=6&name=${encodeURIComponent(q)}`, controller.signal);
        state.results = data.results || [];
        $("#status").textContent = state.results.length ? "" : "No destinations found.";
        $("#results").innerHTML = state.results
            .map((p) => `<button type="button" class="item" data-id="${p.id}">${esc([p.name, p.admin1, p.country].filter(Boolean).join(", "))}</button>`)
            .join("");
    } catch (error) {
        if (error.name !== "AbortError") showError($("#status"), "Destination search failed.", search);
    }
}

$("#city-input").addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(search, 400);
});
$("#search-form").addEventListener("submit", (e) => { e.preventDefault(); search(); });
$("#results").addEventListener("click", (e) => {
    const card = e.target.closest("[data-id]");
    if (!card) return;
    state.place = state.results.find((p) => p.id === Number(card.dataset.id));
    $("#results").innerHTML = "";
    save();
    loadWeather();
});

// Weather
function describe(code) {
    if (code === 0) return ["Clear", "☀️"];
    if (code <= 3) return ["Partly cloudy", "⛅"];
    if (code <= 48) return ["Fog", "🌫️"];
    if (code <= 67) return ["Rain", "🌧️"];
    if (code <= 77) return ["Snow", "❄️"];
    if (code <= 82) return ["Rain showers", "🌦️"];
    if (code <= 86) return ["Snow showers", "🌨️"];
    return ["Thunderstorm", "⛈️"];
}

let weatherRequest = 0;

async function loadWeather() {
    const p = state.place;
    if (!p) return;
    const id = ++weatherRequest;
    $("#weather-section").hidden = true;
    $("#status").textContent = "Loading weather information...";
    $("#search-button").disabled = true;
    try {
        const { current: c, daily: d } = await getJSON(
            `https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&timezone=auto&forecast_days=7` +
            "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,precipitation_probability" +
            "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset");
        if (id !== weatherRequest) return;
        const [condition, icon] = describe(c.weather_code);
        const values = {
            "location-name": `${p.name}, ${p.country || ""}`,
            "current-icon": icon,
            "current-temperature": `${c.temperature_2m}°C`,
            "current-condition": condition,
            "feels-like": `${c.apparent_temperature}°C`,
            humidity: `${c.relative_humidity_2m}%`,
            "wind-speed": `${c.wind_speed_10m} km/h`,
            rain: `${c.precipitation_probability ?? 0}%`,
            sunrise: d.sunrise[0].slice(11),
            sunset: d.sunset[0].slice(11),
        };
        for (const [key, value] of Object.entries(values)) document.getElementById(key).textContent = value;
        $("#forecast-grid").innerHTML = d.time.map((day, i) => {
            const [label, emoji] = describe(d.weather_code[i]);
            const chance = d.precipitation_probability_max[i] ?? 0;
            return `<article class="forecast-card ${chance >= 50 ? "wet" : ""}">
                <h4>${new Date(day + "T00:00").toLocaleDateString("en", { weekday: "long" })}</h4>
                <div class="forecast-icon">${emoji}</div>
                <p class="forecast-condition">${label}</p>
                <p class="forecast-temperature">${d.temperature_2m_max[i]}° / ${d.temperature_2m_min[i]}°</p>
                <p class="forecast-rain">Rain ${chance}%</p>
            </article>`;
        }).join("");
        showPlaceInfo();
        $("#weather-section").hidden = false;
        $("#status").textContent = "";
    } catch {
        if (id === weatherRequest) showError($("#status"), "Weather information could not be loaded.", loadWeather);
    } finally {
        if (id === weatherRequest) $("#search-button").disabled = false;
    }
}

function showPlaceInfo() {
    const p = state.place;
    if (!p) return;
    const time = new Date().toLocaleTimeString("en", { timeZone: p.timezone, hour: "2-digit", minute: "2-digit" });
    $("#place-info").textContent = `${p.admin1 || ""} | Local time ${time} (${p.timezone}) | ${p.latitude.toFixed(2)}, ${p.longitude.toFixed(2)} | Population ${p.population?.toLocaleString() ?? "not available"}`;
}
setInterval(showPlaceInfo, 30000);
$("#refresh").addEventListener("click", loadWeather);

// Currency
async function convert() {
    const form = $("#fx-form");
    const { amount, from, to } = Object.fromEntries(new FormData(form));
    const out = $("#fx-result");
    if (!(Number(amount) > 0)) return (out.textContent = "Enter an amount greater than zero.");
    if (from === to) return (out.textContent = "Choose two different currencies.");
    const btn = form.querySelector("button");
    btn.disabled = true;
    out.textContent = "Calculating exchange rate...";
    try {
        const data = await getJSON(`https://api.frankfurter.dev/v1/latest?base=${from}&symbols=${to}`);
        const rate = data.rates[to];
        out.textContent = `${amount} ${from} = ${(amount * rate).toFixed(2)} ${to} (1 ${from} = ${rate} ${to}, updated ${data.date})`;
    } catch {
        showError(out, "Currency conversion failed.", convert);
    } finally {
        btn.disabled = false;
    }
}
$("#fx-form").addEventListener("submit", (e) => { e.preventDefault(); convert(); });

// Itinerary and budget
const total = (list) => list.reduce((sum, a) => sum + Number(a.cost), 0);

function render() {
    const date = $("#f-date").value;
    const category = $("#f-cat").value;
    const list = state.acts
        .filter((a) => (!date || a.date === date) && (!category || a.category === category))
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const days = [...new Set(list.map((a) => a.date))];
    $("#count").textContent = `${list.length} activities`;
    $("#activities").innerHTML = days.map((day) => {
        const items = list.filter((a) => a.date === day);
        return `<h4>${esc(day)}: ${money(total(items))}</h4>` + items.map((a) => `
            <article class="item">
                <strong>${esc(a.start)} to ${esc(a.end)}: ${esc(a.title)}</strong>
                <p>${esc(a.category)} at ${esc(a.location)}, ${money(a.cost)}</p>
                <details><summary>Notes</summary>${esc(a.notes) || "No notes."}</details>
                <button class="btn" data-action="edit" data-uid="${esc(a.uid)}">Edit</button>
                <button class="btn" data-action="delete" data-uid="${esc(a.uid)}">Delete</button>
            </article>`).join("");
    }).join("") || "<p>No activities to show. Add one or clear the filters.</p>";

    const spent = total(state.acts);
    const dayCount = new Set(state.acts.map((a) => a.date)).size || 1;
    const used = state.budget ? Math.round((spent / state.budget) * 100) : 0;
    const byCategory = state.acts.reduce((acc, a) => ({ ...acc, [a.category]: (acc[a.category] || 0) + Number(a.cost) }), {});
    $("#budget-stats").innerHTML = `
        <p>Spent ${money(spent)} | Remaining ${money(state.budget - spent)} | Daily average ${money(spent / dayCount)}</p>
        <progress max="100" value="${Math.min(used, 100)}"></progress>
        <p>${state.budget ? `${used}% of budget used` : "Set a budget to track usage."}</p>
        <ul>${Object.entries(byCategory).map(([k, v]) => `<li>${esc(k)}: ${money(v)}</li>`).join("")}</ul>`;
}

const actForm = $("#act-form");

function openModal(activity) {
    actForm.reset();
    actForm.elements.uid.value = "";
    $("#form-error").textContent = "";
    if (activity) for (const [k, v] of Object.entries(activity)) actForm.elements[k].value = v;
    $("#modal").showModal();
}

actForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const a = Object.fromEntries(new FormData(actForm));
    a.title = a.title.trim();
    a.location = a.location.trim();
    const clash = state.acts.find((b) => b.uid !== a.uid && b.date === a.date && a.start < b.end && a.end > b.start);
    let error = "";
    if (!a.title || !a.date || !a.start || !a.end || !a.location) error = "Fill in title, date, start, end and location.";
    else if (a.end <= a.start) error = "End time must be after start time.";
    else if (a.cost === "" || Number(a.cost) < 0) error = "Cost must be zero or more.";
    else if (clash) error = `This overlaps with "${clash.title}" (${clash.start} to ${clash.end}).`;
    if (error) return ($("#form-error").textContent = error);

    if (a.uid) state.acts = state.acts.map((b) => (b.uid === a.uid ? a : b));
    else state.acts.push({ ...a, uid: String(Date.now()) });
    save();
    render();
    $("#modal").close();
});

$("#activities").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const activity = state.acts.find((a) => a.uid === btn.dataset.uid);
    if (btn.dataset.action === "edit") return openModal(activity);
    state.acts = state.acts.filter((a) => a !== activity);
    save();
    render();
});

$("#add").addEventListener("click", () => openModal());
$("#cancel").addEventListener("click", () => $("#modal").close());
$("#f-date").addEventListener("change", render);
$("#f-cat").addEventListener("change", render);
$("#budget").addEventListener("input", (e) => {
    state.budget = Math.max(0, Number(e.target.value));
    save();
    render();
});
$("#theme").addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.body.classList.toggle("dark", state.theme === "dark");
    save();
});

// Start
document.body.classList.toggle("dark", state.theme === "dark");
$("#budget").value = state.budget || "";
render();
loadWeather();
