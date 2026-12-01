// Ask box. A question about a place flies the map there, turns traffic on,
// and answers from the live traffic and weather snapshot.

export function createAsk(world) {
  const map = world.map;
  const form = document.getElementById("ask");
  const input = document.getElementById("ask-input");
  const log = document.getElementById("ask-log");
  const areaBtn = document.getElementById("ask-area");
  const chip = document.getElementById("ask-chip");
  const history = [];
  let lastPlace = "";
  let busy = false;
  let armed = false;
  let drawing = false;
  let origin = null;
  let selection = null;

  const marquee = document.createElement("div");
  marquee.className = "ask-marquee";
  marquee.hidden = true;
  map.getCanvasContainer().appendChild(marquee);

  const paint = (a, b) => {
    const left = Math.min(a.x, b.x);
    const top = Math.min(a.y, b.y);
    marquee.style.left = `${left}px`;
    marquee.style.top = `${top}px`;
    marquee.style.width = `${Math.abs(b.x - a.x)}px`;
    marquee.style.height = `${Math.abs(b.y - a.y)}px`;
  };

  const syncSelection = () => {
    if (!selection) return;
    const sw = map.project([selection.west, selection.south]);
    const ne = map.project([selection.east, selection.north]);
    paint(sw, ne);
    marquee.hidden = false;
  };

  const clearSelection = () => {
    selection = null;
    marquee.hidden = true;
    chip.hidden = true;
    input.placeholder = "Ask about a place — traffic, weather, whether to go";
  };

  const arm = (on) => {
    armed = on;
    areaBtn.setAttribute("aria-pressed", String(on));
    map.getCanvas().style.cursor = on ? "crosshair" : "";
    if (on) map.dragPan.disable();
    else map.dragPan.enable();
  };

  areaBtn.addEventListener("click", () => arm(!armed));
  document.getElementById("ask-clear").addEventListener("click", () => {
    clearSelection();
    arm(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && armed) arm(false);
  });

  map.on("mousedown", (event) => {
    if (!armed || (event.originalEvent && event.originalEvent.button)) return;
    drawing = true;
    origin = event.point;
    marquee.hidden = false;
    paint(origin, origin);
    event.originalEvent?.preventDefault();
  });
  map.on("mousemove", (event) => {
    if (drawing) paint(origin, event.point);
  });
  const finish = (point) => {
    if (!drawing) return;
    drawing = false;
    const box = Math.hypot(point.x - origin.x, point.y - origin.y);
    if (box < 12) {
      marquee.hidden = !selection;
      if (selection) syncSelection();
      return;
    }
    const a = map.unproject(origin);
    const b = map.unproject(point);
    selection = {
      west: Math.min(a.lng, b.lng),
      east: Math.max(a.lng, b.lng),
      south: Math.min(a.lat, b.lat),
      north: Math.max(a.lat, b.lat),
    };
    chip.hidden = false;
    input.placeholder = "Ask about this area";
    arm(false);
    syncSelection();
    world.swallowNextClick();
    input.focus();
  };
  map.on("mouseup", (event) => finish(event.point));
  map.on("move", syncSelection);

  form.querySelector(".ask-grip").addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = form.getBoundingClientRect();
    const dx = event.clientX - rect.left;
    const dy = event.clientY - rect.top;
    form.classList.add("ask-moved");
    const move = (ev) => {
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, ev.clientX - dx));
      const top = Math.min(window.innerHeight - 56, Math.max(8, ev.clientY - dy));
      form.style.left = `${left}px`;
      form.style.top = `${top}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });

  const pinLog = () => {
    const answers = log.querySelectorAll(".ask-a");
    if (answers.length > 1 && !log.classList.contains("is-scroll")) {
      const first = answers[0];
      const height = first.offsetTop + first.offsetHeight + 8;
      log.style.maxHeight = `${Math.max(132, Math.min(height, 240))}px`;
      log.classList.add("is-scroll");
    }
    log.scrollTop = log.scrollHeight;
  };

  const show = (el, text, caret) => {
    el.textContent = text;
    if (caret) el.insertAdjacentHTML("beforeend", '<span class="caret"></span>');
    pinLog();
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || busy) return;
    input.value = "";
    busy = true;
    input.disabled = true;
    log.hidden = false;

    const asked = document.createElement("p");
    asked.className = "ask-q";
    asked.textContent = question;
    const answer = document.createElement("p");
    answer.className = "ask-a";
    log.append(asked, answer);
    show(answer, "", true);

    let text = "";
    try {
      const center = world.map.getCenter();
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          q: question,
          history: history.slice(-6),
          place: lastPlace,
          center: { lat: center.lat, lng: center.lng },
          area: selection,
        }),
      });
      if (!response.ok || !response.body) throw new Error("bad response");
      const reader = response.body.getReader();
      const decode = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decode.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop();
        for (const block of blocks) {
          let name = "message";
          let data = "";
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) name = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (!data) continue;
          const payload = JSON.parse(data);
          if (name === "place") {
            lastPlace = payload.label || lastPlace;
            if (payload.layers) window.dispatchEvent(new CustomEvent("wo-show-layers", { detail: payload.layers }));
            if (payload.clearArea) clearSelection();
            if (!payload.keep && Number.isFinite(payload.lat) && Number.isFinite(payload.lng)) {
              world.stopSpin();
              world.flyToCity(payload.lng, payload.lat, payload.zoom || 15.6, 0);
            }
          } else if (name === "chunk" && payload.text) {
            text += payload.text;
            show(answer, text, true);
          } else if (name === "fail") {
            text = payload.message || "Couldn't answer that.";
            show(answer, text, false);
          } else if (name === "done" && payload.label) {
            lastPlace = payload.label;
          }
        }
      }
      if (!text) show(answer, "No answer came back.", false);
      else show(answer, text, false);
    } catch {
      text = "Couldn't reach the server.";
      show(answer, text, false);
    }
    history.push({ role: "user", content: question }, { role: "assistant", content: text });
    busy = false;
    input.disabled = false;
    input.focus();
  });
}
