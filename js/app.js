(function () {
  "use strict";

  var cfg = window.STATION_CONFIG || {};
  var demo = !cfg.apiUrl || !cfg.apiKey;
  var MAX_POINTS = 300;
  var STALE_AFTER = 25 * 60 * 1000; // two missed 10-minute logs
  var drawIn = true;                // animate the chart line on first draw

  var unit = localStorage.getItem("station-unit") || "C";
  var chartMetric = "temperature";
  var history = [];
  var failures = 0;

  function $(id) { return document.getElementById(id); }

  // ---------- helpers ----------

  // Roll a number up or down to its new value instead of snapping
  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function countTo(el, target, digits, show) {
    show = show || function (v) { return v.toFixed(digits); };
    if (target === null || target === undefined) { el.textContent = "--"; delete el.dataset.v; return; }
    // first reading counts up from zero, later ones from the old value
    var from = el.dataset.v === undefined ? 0 : parseFloat(el.dataset.v);
    el.dataset.v = target;
    if (from === target || still) { el.textContent = show(target); return; }
    var began = performance.now();
    (function step(now) {
      var p = clamp((now - began) / 900, 0, 1);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = show(from + (target - from) * eased);
      if (p < 1 && el.dataset.v == target) requestAnimationFrame(step);
    })(began);
  }

  // Sunrise and sunset from the station's coordinates (standard solar
  // approximation, good to a few minutes)
  function sunTimes(lat, lon, date) {
    var rad = Math.PI / 180;
    var dayOfYear = Math.floor((date - new Date(date.getFullYear(), 0, 0)) / 86400000);
    var decl = -23.44 * Math.cos(rad * 360 / 365 * (dayOfYear + 10));
    var cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl * rad)) /
      (Math.cos(lat * rad) * Math.cos(decl * rad));
    if (Math.abs(cosH) > 1) return null; // polar day or night
    var halfDay = Math.acos(cosH) / rad * 4; // minutes
    var b = rad * 360 / 365 * (dayOfYear - 81);
    var eqTime = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
    var noon = 720 - 4 * lon - eqTime; // minutes after 00:00 UTC
    var base = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return { rise: base + (noon - halfDay) * 60000, set: base + (noon + halfDay) * 60000 };
  }

  var sunAt = 0; // where the sun is currently drawn, 0..1 along the arc

  function placeSun(frac) {
    var path = $("skyPath");
    var pt = path.getPointAtLength(path.getTotalLength() * frac);
    $("sunDot").setAttribute("transform", "translate(" + pt.x + " " + pt.y + ")");
    $("skyDone").style.strokeDasharray = (frac * 100) + " 100";
    sunAt = frac;
  }

  function renderSky(lat, lon) {
    var sky = $("sky");
    var times = lat === null || lon === null ? null : sunTimes(lat, lon, new Date());
    sky.hidden = !times;
    if (!times) return;

    var now = Date.now();
    var up = now >= times.rise && now <= times.set;
    var target = up ? (now - times.rise) / (times.set - times.rise) : now > times.set ? 1 : 0;
    $("sunrise").textContent = timeOf(times.rise);
    $("sunset").textContent = timeOf(times.set);
    sky.classList.toggle("night", !up);

    if (up) {
      var left = Math.round((times.set - now) / 60000);
      $("skyNote").textContent = Math.floor(left / 60) + " h " + (left % 60) + " min of daylight left";
    } else {
      $("skyNote").textContent = "Sun is down";
    }

    if (still || Math.abs(target - sunAt) < 0.02) { placeSun(target); return; }
    var from = sunAt, began = performance.now();
    (function step(t) {
      var p = clamp((t - began) / 1800, 0, 1);
      placeSun(from + (target - from) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    })(began);
  }

  function num(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function toUnit(c) { return unit === "F" ? c * 9 / 5 + 32 : c; }

  function fmt(v, digits) {
    if (v === null || v === undefined) return "--";
    return v.toFixed(digits === undefined ? 1 : digits);
  }

  function fmtTemp(c) {
    return c === null || c === undefined ? "--" : fmt(toUnit(c)) + "°";
  }

  function fmtLux(v) {
    if (v === null || v === undefined) return "--";
    return Math.round(v).toLocaleString("en-IN");
  }

  function timeOf(t, withSeconds) {
    var opts = { hour: "2-digit", minute: "2-digit", hour12: false };
    if (withSeconds) opts.second = "2-digit";
    return new Date(t).toLocaleTimeString([], opts);
  }

  // Magnus formula
  function dewPoint(t, rh) {
    if (t === null || rh === null || rh <= 0) return null;
    var g = Math.log(rh / 100) + (17.62 * t) / (243.12 + t);
    return (243.12 * g) / (17.62 - g);
  }

  // NOAA heat index, only meaningful when it is warm and humid
  function feelsLike(t, rh) {
    if (t === null) return null;
    if (rh === null || t < 27 || rh < 40) return t;
    var f = t * 9 / 5 + 32;
    var hi = -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh
      - 0.00683783 * f * f - 0.05481717 * rh * rh + 0.00122874 * f * f * rh
      + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh;
    return (hi - 32) * 5 / 9;
  }

  // ---------- wording ----------

  function tempWord(t) {
    if (t < 5) return "Bitterly cold";
    if (t < 12) return "Cold";
    if (t < 19) return "Cool";
    if (t < 26) return "Mild";
    if (t < 33) return "Warm";
    if (t < 40) return "Hot";
    return "Scorching";
  }

  function humidityNote(rh) {
    if (rh < 30) return "Dry air";
    if (rh < 60) return "Comfortable";
    if (rh < 80) return "Humid";
    return "Very humid, close to saturation";
  }

  function windNote(kmh) {
    // Beaufort scale
    var steps = [
      [1, "Calm"], [6, "Light air"], [12, "Light breeze"], [20, "Gentle breeze"],
      [29, "Moderate breeze"], [39, "Fresh breeze"], [50, "Strong breeze"],
      [62, "Near gale"], [75, "Gale"], [89, "Strong gale"], [103, "Storm"]
    ];
    for (var i = 0; i < steps.length; i++) {
      if (kmh < steps[i][0]) return steps[i][1];
    }
    return "Violent storm";
  }

  function windKmh(v) {
    var u = (cfg.windUnit || "km/h").toLowerCase();
    if (u === "m/s") return v * 3.6;
    if (u === "mph") return v * 1.609;
    return v;
  }

  function rainNote(mm) {
    if (mm <= 0) return "No rain recorded";
    if (mm < 2.5) return "Light rain";
    if (mm < 10) return "Moderate rain";
    if (mm < 50) return "Heavy rain";
    return "Very heavy rain";
  }

  function lightNote(lux) {
    if (lux < 1) return "Dark";
    if (lux < 50) return "Twilight or street lighting";
    if (lux < 1000) return "Dim, heavy cloud or indoors";
    if (lux < 10000) return "Overcast daylight";
    if (lux < 32000) return "Bright daylight";
    return "Direct sunlight";
  }

  function compass(deg) {
    var names = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
      "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return names[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
  }

  function summary(r) {
    if (r.temperature === null) return "Waiting for the temperature sensor.";
    var parts = [tempWord(r.temperature)];
    if (r.rainfall !== null && r.rainfall > 0) parts.push("with rain");
    else if (r.humidity !== null && r.humidity >= 75) parts.push("and humid");
    else if (r.humidity !== null && r.humidity < 30) parts.push("and dry");

    var s = parts.join(" ");
    if (r.wind !== null) s += ", " + windNote(windKmh(r.wind)).toLowerCase();
    if (r.light !== null) s += r.light < 50 ? " under a dark sky." : r.light > 32000 ? " in full sun." : ".";
    else s += ".";
    return s;
  }

  // ---------- data ----------

  var sim = { wind: 9, drift: 0, rain: 0 };

  function demoReading(at) {
    var d = new Date(at);
    var h = d.getHours() + d.getMinutes() / 60;
    var sun = Math.max(0, Math.sin((h - 6) / 12 * Math.PI));
    sim.drift = clamp(sim.drift + (Math.random() - 0.5) * 0.3, -1.5, 1.5);
    sim.wind = clamp(sim.wind + (Math.random() - 0.5) * 3, 0, 38);
    sim.rain = Math.random() < 0.04 ? Math.random() * 4 : Math.max(0, sim.rain - 0.3);
    var cloud = 0.75 + Math.random() * 0.25;
    return {
      t: at,
      temperature: 18 + 10 * sun + sim.drift,
      humidity: clamp(82 - 34 * sun - sim.drift * 3 + Math.random() * 2, 15, 100),
      rainfall: Math.round(sim.rain * 10) / 10,
      wind: sim.wind,
      windDirection: null,
      light: sun > 0 ? 300 + 88000 * sun * cloud : 0.5 + Math.random(),
      pressure: 1008 + sim.drift,
      rainHour: null, rainWeek: null,
      battery: null, signal: null, sdCard: null, firmware: null, lat: null, lon: null
    };
  }

  // The API wants dates as dd-mm-yyyy
  function dayStamp(d) {
    function two(n) { return n < 10 ? "0" + n : "" + n; }
    return two(d.getDate()) + "-" + two(d.getMonth() + 1) + "-" + d.getFullYear();
  }

  function toReading(item) {
    return {
      // "2026-11-13 11:40:00", station local time
      t: new Date(String(item.TimeStamp).replace(" ", "T")).getTime(),
      temperature: num(item.CurrentTemperature),
      humidity: num(item.CurrentHumidity),
      pressure: num(item.AtmPressure),
      rainfall: num(item.RainfallDaily),
      rainHour: num(item.RainfallHourly),
      rainWeek: num(item.RainfallWeekly),
      wind: num(item.WindSpeed),
      windDirection: num(item.WindDirection),
      light: num(item.LightIntensity),
      battery: num(item.BatteryVoltage),
      signal: num(item.SignalStrength),
      sdCard: item.SDcardStatus || null,
      firmware: item.FirmwareVersion || null,
      lat: num(item.Latitude),
      lon: num(item.Longitude)
    };
  }

  function requestRange(from, to) {
    var url = cfg.apiUrl +
      "?startdate=" + dayStamp(from) +
      "&enddate=" + dayStamp(to) +
      "&deviceid=" + encodeURIComponent(cfg.deviceId) +
      "&key=" + encodeURIComponent(cfg.apiKey);

    return fetch(url, { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (json) {
        return (json.items || []).map(toReading)
          .filter(function (r) { return !isNaN(r.t); })
          .sort(function (a, b) { return a.t - b.t; });
      });
  }

  // One call returns every reading logged today. Just after midnight
  // today's list is still empty, so fall back to yesterday as well.
  function fetchDay() {
    var now = new Date();
    return requestRange(now, now).then(function (rows) {
      if (rows.length) return rows;
      return requestRange(new Date(now.getTime() - 86400000), now);
    });
  }

  function seedDemo() {
    var now = Date.now();
    for (var i = 48; i > 0; i--) history.push(demoReading(now - i * 150000));
  }

  // ---------- rendering ----------

  function setStatus(state, text) {
    $("status").dataset.state = state;
    $("statusText").textContent = text;
  }

  function render(r) {
    countTo($("tempValue"), r.temperature === null ? null : Math.round(toUnit(r.temperature) * 10) / 10, 1);
    $("tempUnit").textContent = "°" + unit;
    $("summary").textContent = summary(r);
    $("feelsLike").textContent = fmtTemp(feelsLike(r.temperature, r.humidity));
    $("dewPoint").textContent = fmtTemp(dewPoint(r.temperature, r.humidity));
    $("pressure").textContent = r.pressure === null ? "--" : Math.round(r.pressure) + " hPa";
    $("updatedAt").textContent = timeOf(r.t);

    var temps = history.map(function (x) { return x.temperature; })
      .filter(function (v) { return v !== null; });
    $("dayHigh").textContent = temps.length ? fmtTemp(Math.max.apply(null, temps)) : "--";
    $("dayLow").textContent = temps.length ? fmtTemp(Math.min.apply(null, temps)) : "--";

    // humidity
    countTo($("humValue"), r.humidity === null ? null : Math.round(r.humidity), 0);
    $("humArc").style.strokeDasharray = (r.humidity === null ? 0 : clamp(r.humidity, 0, 100)) + " 100";
    $("humNote").textContent = r.humidity === null ? "No reading" : humidityNote(r.humidity);

    // rain
    countTo($("rainValue"), r.rainfall, 1);
    var rainingNow = r.rainHour !== null && r.rainHour !== undefined ? r.rainHour > 0 : r.rainfall > 0;
    document.querySelector('.card[data-metric="rainfall"]').classList.toggle("raining", !!rainingNow);
    $("rainFill").style.height = (r.rainfall === null ? 0 : clamp(r.rainfall / (cfg.rainMax || 50), 0, 1) * 100) + "%";
    var rainText = r.rainfall === null ? "No reading" : rainNote(r.rainfall);
    if (r.rainHour !== null && r.rainWeek !== null) {
      rainText = "Last hour " + fmt(r.rainHour) + " · week " + fmt(r.rainWeek) + " " + (cfg.rainUnit || "mm");
    }
    $("rainNote").textContent = rainText;

    // wind
    var windFrac = r.wind === null ? 0 : clamp(r.wind / (cfg.windMax || 60), 0, 1);
    countTo($("windValue"), r.wind, 1);
    // streaks take 6 s to cross in a light breeze, about 1 s in a gale
    var kmh = r.wind === null ? 0 : windKmh(r.wind);
    $("gusts").classList.toggle("calm", kmh < 1);
    $("gusts").style.setProperty("--gust", clamp(6 - kmh * 0.08, 1, 6).toFixed(2) + "s");
    $("windArc").style.strokeDasharray = (windFrac * 100) + " 100";
    $("windNeedle").style.transform = "rotate(" + (-90 + windFrac * 180) + "deg)";
    $("windNote").textContent = r.wind === null ? "No reading" : windNote(windKmh(r.wind));
    $("windDir").textContent = r.windDirection === null || r.windDirection === undefined
      ? "Speed" : "From " + compass(r.windDirection);

    // light, on a log scale from 1 to 100,000 lux
    countTo($("lightValue"), r.light === null ? null : Math.round(r.light), 0, fmtLux);
    var pos = r.light === null ? 0 : clamp(Math.log10(Math.max(r.light, 1)) / 5, 0, 1);
    $("lightMarker").style.left = (pos * 100) + "%";
    $("lightNote").textContent = r.light === null ? "No reading" : lightNote(r.light);

    renderHealth(r);
    renderSky(r.lat, r.lon);
    renderTempTrend(r);
    setScene(r);
    renderLog();
    drawChart();
  }

  // ---------- theme and weather effects ----------

  var themeMode = localStorage.getItem("station-theme-mode") || "auto"; // auto | light | dark
  var nightNow = false;

  function applyTheme() {
    var dark = themeMode === "dark" || (themeMode === "auto" && nightNow);
    if (dark) document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    $("themeLabel").textContent = themeMode.charAt(0).toUpperCase() + themeMode.slice(1);
  }

  function rnd(a, b) { return a + Math.random() * (b - a); }

  function addLayer(name, count, style) {
    var layer = document.createElement("div");
    layer.className = "fx fx-" + name;
    layer.id = "fx-" + name;
    for (var i = 0; i < count; i++) {
      var bit = document.createElement("i");
      bit.style.cssText = style(i);
      layer.appendChild(bit);
    }
    $("ambience").appendChild(layer);
  }

  // Negative delays start every particle part-way through its loop,
  // so a layer looks settled the moment it fades in.
  function buildAmbience() {
    addLayer("stars", 46, function () {
      return "left:" + rnd(0, 100) + "%;top:" + rnd(0, 78) + "%;--s:" + rnd(1, 2.6) + "px;--d:" +
        rnd(2.5, 6) + "s;--w:-" + rnd(0, 6) + "s";
    });
    addLayer("heat", 1, function () { return ""; });
    addLayer("mist", 3, function (i) {
      return "top:" + [10, 38, 66][i] + "%;--d:" + [38, 52, 45][i] + "s";
    });
    addLayer("frost", 20, function () {
      return "left:" + rnd(0, 100) + "%;--s:" + rnd(2, 4) + "px;--d:" + rnd(9, 16) + "s;--w:-" + rnd(0, 16) + "s";
    });
    addLayer("wind", 7, function () {
      return "top:" + rnd(8, 92) + "%;--len:" + rnd(120, 320) + "px;--d:" + rnd(1.6, 3.4) + "s;--w:-" + rnd(0, 3) + "s";
    });
    addLayer("rain", 30, function () {
      return "left:" + rnd(0, 108) + "%;--len:" + rnd(40, 95) + "px;--d:" + rnd(0.7, 1.3) + "s;--w:-" + rnd(0, 2) + "s";
    });
  }

  // To preview weather that isn't happening today, add to the address:
  //   ?sky=clear | cloudy | rain | mist | dusk | night
  //   ?fx=wind,frost,heat   (extra effects, comma separated)
  var query = new URLSearchParams(location.search);
  var forcedSky = query.get("sky");
  var forcedFx = (query.get("fx") || "").split(",").filter(Boolean);

  function setScene(r) {
    var now = Date.now();
    var times = r.lat !== null && r.lon !== null ? sunTimes(r.lat, r.lon, new Date()) : null;
    var night = times ? (now < times.rise || now > times.set) : (r.light !== null && r.light < 10);
    // well clear of dawn and dusk, when low light just means a low sun
    var midDay = times ? (now > times.rise + 5400000 && now < times.set - 5400000) : !night;

    var raining = r.rainHour !== null && r.rainHour !== undefined ? r.rainHour > 0 : r.rainfall > 0;
    var kmh = r.wind === null ? 0 : windKmh(r.wind);
    var t = r.temperature;

    var misty = r.humidity !== null && r.humidity >= 88;
    var dusk = !!times && (Math.abs(now - times.rise) < 2400000 || Math.abs(now - times.set) < 2400000);
    var dayFrac = times ? clamp((now - times.rise) / (times.set - times.rise), 0, 1) : 0.5;

    // The station has no cloud sensor, so cloud cover is judged from the
    // light sensor: is it much dimmer than this sensor's own clear-sky
    // level for this time of day?
    var cloudy = false;
    if (times && midDay && r.light !== null) {
      var clearPeak = 20000;
      history.forEach(function (h) { if (h.light > clearPeak) clearPeak = h.light; });
      cloudy = r.light < 0.45 * clearPeak * Math.sin(Math.PI * dayFrac);
    }

    var sky = night ? "night" : raining ? "rain" : misty ? "mist" : dusk ? "dusk" : cloudy ? "cloudy" : "clear";
    if (forcedSky) {
      sky = forcedSky;
      night = sky === "night";
      raining = sky === "rain";
      misty = sky === "mist";
    }

    var fx = {
      rain: raining,
      stars: night && !raining,
      mist: misty,
      wind: kmh >= 29,                 // fresh breeze and up
      frost: t !== null && t <= 8,
      heat: t !== null && t >= 35
    };
    forcedFx.forEach(function (k) { if (k in fx) fx[k] = true; });

    Object.keys(fx).forEach(function (k) { $("fx-" + k).classList.toggle("on", !!fx[k]); });

    var body = document.body;
    body.dataset.sky = sky;

    // the sun travels left to right across the top of the page
    $("skySun").style.left = (8 + dayFrac * 84) + "%";
    $("skySun").style.top = (40 - 28 * Math.sin(Math.PI * dayFrac)) + "%";
    body.classList.toggle("is-rain", !!fx.rain);
    body.classList.toggle("t-cold", fx.frost || (t !== null && t < 12));
    body.classList.toggle("t-warm", !fx.heat && t !== null && t >= 28);
    body.classList.toggle("t-hot", !!fx.heat);

    nightNow = night;
    applyTheme();
  }

  // Compare with the reading from about half an hour ago
  function renderTempTrend(r) {
    var el = $("tempTrend");
    var earlier = null;
    for (var i = history.length - 1; i >= 0; i--) {
      if (history[i].t <= r.t - 25 * 60000 && history[i].temperature !== null) { earlier = history[i]; break; }
    }
    el.hidden = !earlier || r.temperature === null || r.t - earlier.t > 90 * 60000;
    if (el.hidden) return;

    var diff = r.temperature - earlier.temperature;
    if (unit === "F") diff = diff * 9 / 5;
    var mins = Math.round((r.t - earlier.t) / 60000);
    var dir = diff >= 0.2 ? "up" : diff <= -0.2 ? "down" : "flat";
    el.className = "temp-trend " + dir;
    el.firstChild.textContent = dir === "up" ? "↑" : dir === "down" ? "↓" : "→";
    el.lastChild.textContent = dir === "flat"
      ? "Steady over the last " + mins + " min"
      : (dir === "up" ? "Up " : "Down ") + Math.abs(diff).toFixed(1) + "° in the last " + mins + " min";
  }

  // Battery, signal and position of the station itself
  function renderHealth(r) {
    var bits = [];
    if (r.battery !== null) bits.push("Battery " + r.battery.toFixed(2) + " V");
    if (r.signal !== null) bits.push("Signal " + r.signal + " dBm");
    if (r.sdCard) bits.push("SD card " + String(r.sdCard).toLowerCase());
    if (r.firmware) bits.push("Firmware " + r.firmware);
    $("footLeft").textContent = bits.join("  ·  ");

    if (r.lat !== null && r.lon !== null) {
      $("stationPlace").textContent = Math.abs(r.lat).toFixed(4) + "° " + (r.lat >= 0 ? "N" : "S") + ", " +
        Math.abs(r.lon).toFixed(4) + "° " + (r.lon >= 0 ? "E" : "W");
    }
  }

  function renderLog() {
    var rows = history.slice(-6).reverse().map(function (r) {
      return "<tr><td>" + timeOf(r.t) + "</td><td>" + fmtTemp(r.temperature) +
        "</td><td>" + (r.humidity === null ? "--" : Math.round(r.humidity) + "%") +
        "</td><td>" + fmt(r.rainfall) + "</td><td>" + fmt(r.wind) +
        "</td><td>" + fmtLux(r.light) + "</td></tr>";
    });
    $("logBody").innerHTML = rows.join("");

    var newest = history[history.length - 1].t;
    if (lastLogged && newest !== lastLogged) $("logBody").rows[0].classList.add("fresh");
    lastLogged = newest;
  }

  var lastLogged = 0;

  // ---------- chart ----------

  var metrics = {
    temperature: { color: "var(--c-temperature)", get: function (r) { return r.temperature === null ? null : toUnit(r.temperature); }, unit: function () { return "°" + unit; }, digits: 1 },
    humidity: { color: "var(--c-humidity)", get: function (r) { return r.humidity; }, unit: function () { return "%"; }, digits: 0 },
    rainfall: { color: "var(--c-rainfall)", get: function (r) { return r.rainfall; }, unit: function () { return cfg.rainUnit || "mm"; }, digits: 1, zero: true },
    wind: { color: "var(--c-wind)", get: function (r) { return r.wind; }, unit: function () { return cfg.windUnit || "km/h"; }, digits: 1, zero: true },
    light: { color: "var(--c-light)", get: function (r) { return r.light; }, unit: function () { return "lux"; }, digits: 0, zero: true }
  };

  var plotted = null; // kept for the hover read-out

  function drawChart() {
    var svg = $("chart");
    var m = metrics[chartMetric];
    var pts = [];
    history.forEach(function (r) {
      var v = m.get(r);
      if (v !== null && v !== undefined) pts.push({ t: r.t, v: v });
    });

    $("chartEmpty").hidden = pts.length >= 2;
    if (pts.length < 2) { svg.innerHTML = ""; plotted = null; return; }

    var w = svg.clientWidth, h = svg.clientHeight;
    // no side padding: the line runs from one border of the panel to the other
    var pad = { l: 0, r: 0, t: 18, b: 26 };
    var lo = Math.min.apply(null, pts.map(function (p) { return p.v; }));
    var hi = Math.max.apply(null, pts.map(function (p) { return p.v; }));
    var span = hi - lo || 1;
    lo = m.zero ? Math.max(0, lo - span * 0.1) : lo - span * 0.15;
    hi = hi + span * 0.15;

    var t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    function x(t) { return pad.l + (t - t0) / (t1 - t0 || 1) * (w - pad.l - pad.r); }
    function y(v) { return pad.t + (1 - (v - lo) / (hi - lo)) * (h - pad.t - pad.b); }

    var out = '<defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + m.color + '" stop-opacity=".28"/>' +
      '<stop offset="1" stop-color="' + m.color + '" stop-opacity="0"/></linearGradient></defs>';

    for (var i = 0; i <= 3; i++) {
      var gv = lo + (hi - lo) * i / 3;
      var gy = y(gv);
      var label = hi - lo >= 1000 ? Math.round(gv / 1000) + "k" : gv.toFixed(hi - lo < 10 ? 1 : 0);
      out += '<line class="grid" x1="' + pad.l + '" x2="' + (w - pad.r) + '" y1="' + gy + '" y2="' + gy + '"/>';
      out += '<text x="12" y="' + (gy - 5) + '">' + label + "</text>";
    }

    var ticks = w < 520 ? 3 : 5;
    for (var k = 0; k < ticks; k++) {
      var tt = t0 + (t1 - t0) * k / (ticks - 1);
      var anchor = k === 0 ? "start" : k === ticks - 1 ? "end" : "middle";
      out += '<text x="' + clamp(x(tt), 12, w - 12) + '" y="' + (h - 8) + '" text-anchor="' + anchor + '">' + timeOf(tt) + "</text>";
    }

    var d = pts.map(function (p, n) { return (n ? "L" : "M") + x(p.t).toFixed(1) + " " + y(p.v).toFixed(1); }).join(" ");
    var base = h; // the fill carries on down to the bottom border
    out += '<path d="' + d + " L" + x(t1).toFixed(1) + " " + base + " L" + x(t0).toFixed(1) + " " + base + ' Z" fill="url(#fade)"/>';
    out += '<path class="line' + (drawIn ? " draw" : "") + '" pathLength="1" d="' + d + '" stroke="' + m.color + '"/>';
    out += '<line class="cursor" id="cursor" y1="' + pad.t + '" y2="' + base + '" visibility="hidden"/>';
    var last = pts[pts.length - 1];
    // keep the end dot whole instead of letting the border cut it in half
    function dotX(t) { return clamp(x(t), 7, w - 7); }
    out += '<circle class="halo" cx="' + dotX(last.t) + '" cy="' + y(last.v) + '" r="4" fill="' + m.color + '"/>';
    drawIn = false;
    out += '<circle id="marker" cx="' + dotX(last.t) + '" cy="' + y(last.v) + '" r="3.5" fill="' + m.color + '" stroke="var(--surface)" stroke-width="2"/>';

    svg.innerHTML = out;
    plotted = { pts: pts, x: x, dotX: dotX, y: y, m: m, last: last };
  }

  function chartHover(ev) {
    if (!plotted) return;
    var box = $("chart").getBoundingClientRect();
    var mx = ev.clientX - box.left;
    var best = plotted.pts[0], gap = Infinity;
    plotted.pts.forEach(function (p) {
      var g = Math.abs(plotted.x(p.t) - mx);
      if (g < gap) { gap = g; best = p; }
    });
    var px = plotted.x(best.t), py = plotted.y(best.v);
    var cursor = $("cursor"), marker = $("marker"), tip = $("chartTip");
    cursor.setAttribute("x1", px); cursor.setAttribute("x2", px);
    cursor.setAttribute("visibility", "visible");
    marker.setAttribute("cx", clamp(px, 7, box.width - 7)); marker.setAttribute("cy", py);

    var value = plotted.m.digits === 0 ? Math.round(best.v).toLocaleString("en-IN") : best.v.toFixed(plotted.m.digits);
    tip.innerHTML = "<b>" + value + " " + plotted.m.unit() + "</b><span>" + timeOf(best.t) + "</span>";
    tip.hidden = false;
    tip.style.left = clamp(px, 70, box.width - 70) + "px";
  }

  function chartLeave() {
    $("chartTip").hidden = true;
    if (!plotted) return;
    $("cursor").setAttribute("visibility", "hidden");
    $("marker").setAttribute("cx", plotted.dotX(plotted.last.t));
    $("marker").setAttribute("cy", plotted.y(plotted.last.v));
  }

  // ---------- wiring ----------

  function drawWindTicks() {
    var max = cfg.windMax || 60, out = "";
    for (var i = 0; i <= 4; i++) {
      var a = Math.PI - Math.PI * i / 4;
      var cos = Math.cos(a), sin = Math.sin(a);
      out += '<line class="tick" x1="' + (100 + 72 * cos) + '" y1="' + (100 - 72 * sin) +
        '" x2="' + (100 + 77 * cos) + '" y2="' + (100 - 77 * sin) + '"/>';
      out += '<text class="tick-label" x="' + (100 + 62 * cos) + '" y="' + (103 - 62 * sin) + '">' +
        Math.round(max * i / 4) + "</text>";
    }
    $("windTicks").innerHTML = out;
  }

  function tickClock() {
    var now = new Date();
    $("clockTime").textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    $("clockDate").textContent = now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  }

  function poll() {
    var job;
    if (demo) {
      history.push(demoReading(Date.now()));
      if (history.length > MAX_POINTS) history = history.slice(-MAX_POINTS);
      job = Promise.resolve();
    } else {
      job = fetchDay().then(function (rows) { history = rows; });
    }

    job.then(function () {
      failures = 0;
      if (!history.length) { setStatus("wait", "No readings yet"); return; }
      var latest = history[history.length - 1];
      render(latest);
      if (demo) setStatus("demo", "Simulated");
      else if (Date.now() - latest.t > STALE_AFTER) setStatus("wait", "Last heard " + timeOf(latest.t));
      else setStatus("live", "Live");
    }).catch(function (err) {
      failures++;
      console.warn("Station request failed:", err.message);
      setStatus("down", failures > 1 ? "Station unreachable" : "Retrying");
    });
  }

  function setUnit(next) {
    unit = next;
    localStorage.setItem("station-unit", unit);
    document.querySelectorAll(".unit-toggle button").forEach(function (b) {
      b.classList.toggle("on", b.dataset.unit === unit);
    });
    if (history.length) render(history[history.length - 1]);
  }

  function start() {
    var every = Math.max(5, cfg.refreshSeconds || 15);

    $("stationName").textContent = cfg.stationName || "Weather Station";
    document.title = cfg.stationName || "Weather Station";
    $("modeBadge").hidden = !demo;
    $("rainUnit").textContent = cfg.rainUnit || "mm";
    $("windUnit").textContent = cfg.windUnit || "km/h";
    $("footRight").textContent = "Checks the station every " + every + " s" +
      (demo ? " · simulated readings, no station connected" : "");

    drawWindTicks();
    tickClock();
    setInterval(tickClock, 1000);

    document.querySelectorAll(".unit-toggle button").forEach(function (b) {
      b.addEventListener("click", function () { setUnit(b.dataset.unit); });
    });
    document.querySelectorAll("#chartTabs button").forEach(function (b) {
      b.addEventListener("click", function () {
        chartMetric = b.dataset.metric;
        drawIn = true;
        document.querySelectorAll("#chartTabs button").forEach(function (o) {
          o.classList.toggle("on", o === b);
        });
        drawChart();
      });
    });
    $("themeBtn").addEventListener("click", function () {
      themeMode = themeMode === "auto" ? "light" : themeMode === "light" ? "dark" : "auto";
      localStorage.setItem("station-theme-mode", themeMode);
      applyTheme();
    });
    buildAmbience();
    applyTheme();
    $("chart").addEventListener("mousemove", chartHover);
    $("chart").addEventListener("mouseleave", chartLeave);
    window.addEventListener("resize", drawChart);

    if (demo) seedDemo();
    setUnit(unit);
    poll();
    setInterval(poll, every * 1000);
  }

  start();
})();
