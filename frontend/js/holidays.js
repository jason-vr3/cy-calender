// Published notices and sources are listed in docs/holidays.md. Dates are local civil dates.
const Holidays = (() => {
  const seed = {
    2023: {
      CN: {
        "元旦": "01-01 01-02",
        "春节": "01-21 01-22 01-23 01-24 01-25 01-26 01-27",
        "春节补班": "01-28 01-29",
        "清明节": "04-05",
        "劳动节补班": "04-23 05-06",
        "劳动节": "04-29 04-30 05-01 05-02 05-03",
        "端午节": "06-22 06-23 06-24",
        "端午节补班": "06-25",
        "中秋节、国庆节": "09-29 09-30 10-01 10-02 10-03 10-04 10-05 10-06",
        "中秋节、国庆节补班": "10-07 10-08"
      },
      HK: {
        "一月一日翌日": "01-02",
        "农历年初二": "01-23",
        "农历年初三": "01-24",
        "农历年初四": "01-25",
        "清明节": "04-05",
        "耶稣受难节": "04-07",
        "耶稣受难节翌日": "04-08",
        "复活节星期一": "04-10",
        "劳动节": "05-01",
        "佛诞": "05-26",
        "端午节": "06-22",
        "香港特别行政区成立纪念日": "07-01",
        "中秋节翌日": "09-30",
        "国庆日翌日": "10-02",
        "重阳节": "10-23",
        "圣诞节": "12-25",
        "圣诞节后第一个周日": "12-26"
      }
    },
    2024: {
      CN: {
        "元旦": "01-01",
        "春节补班": "02-04 02-18",
        "春节": "02-10 02-11 02-12 02-13 02-14 02-15 02-16 02-17",
        "清明节": "04-04 04-05 04-06",
        "清明节补班": "04-07",
        "劳动节补班": "04-28 05-11",
        "劳动节": "05-01 05-02 05-03 05-04 05-05",
        "端午节": "06-10",
        "中秋节补班": "09-14",
        "中秋节": "09-15 09-16 09-17",
        "国庆节补班": "09-29 10-12",
        "国庆节": "10-01 10-02 10-03 10-04 10-05 10-06 10-07"
      },
      HK: {
        "一月一日": "01-01",
        "农历年初一": "02-10",
        "农历年初三": "02-12",
        "农历年初四": "02-13",
        "耶稣受难节": "03-29",
        "耶稣受难节翌日": "03-30",
        "复活节星期一": "04-01",
        "清明节": "04-04",
        "劳动节": "05-01",
        "佛诞": "05-15",
        "端午节": "06-10",
        "香港特别行政区成立纪念日": "07-01",
        "中秋节翌日": "09-18",
        "国庆日": "10-01",
        "重阳节": "10-11",
        "圣诞节": "12-25",
        "圣诞节后第一个周日": "12-26"
      }
    },
    2025: {
      CN: {
        "元旦": "01-01",
        "春节补班": "01-26 02-08",
        "春节": "01-28 01-29 01-30 01-31 02-01 02-02 02-03 02-04",
        "清明节": "04-04 04-05 04-06",
        "劳动节补班": "04-27",
        "劳动节": "05-01 05-02 05-03 05-04 05-05",
        "端午节": "05-31 06-01 06-02",
        "国庆节、中秋节补班": "09-28 10-11",
        "国庆节、中秋节": "10-01 10-02 10-03 10-04 10-05 10-06 10-07 10-08"
      },
      HK: {
        "一月一日": "01-01",
        "农历年初一": "01-29",
        "农历年初二": "01-30",
        "农历年初三": "01-31",
        "清明节": "04-04",
        "耶稣受难节": "04-18",
        "耶稣受难节翌日": "04-19",
        "复活节星期一": "04-21",
        "劳动节": "05-01",
        "佛诞": "05-05",
        "端午节": "05-31",
        "香港特别行政区成立纪念日": "07-01",
        "国庆日": "10-01",
        "中秋节翌日": "10-07",
        "重阳节": "10-29",
        "圣诞节": "12-25",
        "圣诞节后第一个周日": "12-26"
      }
    },
    2026: {
      CN: {
        "元旦": "01-01 01-02 01-03",
        "元旦补班": "01-04",
        "春节补班": "02-14 02-28",
        "春节": "02-15 02-16 02-17 02-18 02-19 02-20 02-21 02-22 02-23",
        "清明节": "04-04 04-05 04-06",
        "劳动节": "05-01 05-02 05-03 05-04 05-05",
        "劳动节补班": "05-09",
        "端午节": "06-19 06-20 06-21",
        "国庆节补班": "09-20 10-10",
        "中秋节": "09-25 09-26 09-27",
        "国庆节": "10-01 10-02 10-03 10-04 10-05 10-06 10-07"
      },
      HK: {
        "一月一日": "01-01",
        "农历年初一": "02-17",
        "农历年初二": "02-18",
        "农历年初三": "02-19",
        "耶稣受难节": "04-03",
        "耶稣受难节翌日": "04-04",
        "清明节翌日": "04-06",
        "复活节星期一翌日": "04-07",
        "劳动节": "05-01",
        "佛诞翌日": "05-25",
        "端午节": "06-19",
        "香港特别行政区成立纪念日": "07-01",
        "中秋节翌日": "09-26",
        "国庆日": "10-01",
        "重阳节翌日": "10-19",
        "圣诞节": "12-25",
        "圣诞节后第一个周日": "12-26"
      }
    },
    2027: {
      CN: {
        "元旦": "01-01 01-02 01-03",
        "春节补班": "01-31 02-14",
        "春节": "02-05 02-06 02-07 02-08 02-09 02-10 02-11 02-12 02-13",
        "清明节": "04-03 04-04 04-05",
        "劳动节": "05-01 05-02 05-03 05-04 05-05",
        "劳动节补班": "05-08",
        "端午节": "06-09",
        "中秋节": "09-15",
        "国庆节补班": "09-26 10-09",
        "国庆节": "10-01 10-02 10-03 10-04 10-05 10-06 10-07"
      },
      HK: {
        "一月一日": "01-01",
        "农历年初一": "02-06",
        "农历年初三": "02-08",
        "农历年初四": "02-09",
        "耶稣受难节": "03-26",
        "耶稣受难节翌日": "03-27",
        "复活节星期一": "03-29",
        "清明节": "04-05",
        "劳动节": "05-01",
        "佛诞": "05-13",
        "端午节": "06-09",
        "香港特别行政区成立纪念日": "07-01",
        "中秋节翌日": "09-16",
        "国庆日": "10-01",
        "重阳节": "10-08",
        "圣诞节": "12-25",
        "圣诞节后第一个周日": "12-27"
      }
    }
  };
  const regions = { CN: "中国内地", HK: "中国香港", US: "美国联邦" };
  const flags = { CN: 1, HK: 2, US: 4, work: 8, observed: 16 };
  const pad = n => String(n).padStart(2, "0");
  const iso = d => d.toISOString().slice(0, 10);
  const cache = new Map();
  const pending = new Map();
  const retry = new Map();
  const day = 86400000;

  // Federal holidays for the standard Monday-Friday schedule. Observe New Year
  // in December when the following Jan 1 falls on Saturday.
  function federal(year) {
    const dates = {};
    const put = (d, title) => {
      if (d.getUTCFullYear() === year) dates[iso(d).slice(5)] = title;
    };
    const fixed = (m, d, name, y = year) => {
      const date = new Date(Date.UTC(y, m - 1, d));
      put(date, name);
      const wd = date.getUTCDay();
      if (wd === 6 || wd === 0) put(new Date(+date + (wd ? -day : day)), name + "补休");
    };
    const nth = (month, wd, week, title) => {
      const base = new Date(Date.UTC(year, month - 1, 1 + 7 * (week - 1)));
      base.setUTCDate(base.getUTCDate() + (7 + wd - base.getUTCDay()) % 7);
      put(base, title);
    };
    fixed(1, 1, "元旦");
    fixed(1, 1, "元旦", year + 1);
    nth(1, 1, 3, "马丁·路德·金纪念日");
    nth(2, 1, 3, "华盛顿诞辰");
    const may = new Date(Date.UTC(year, 4, 31));
    may.setUTCDate(31 - (may.getUTCDay() + 6) % 7);
    put(may, "阵亡将士纪念日");
    fixed(6, 19, "六月节");
    fixed(7, 4, "独立日");
    nth(9, 1, 1, "劳动节");
    nth(10, 1, 2, "哥伦布日");
    fixed(11, 11, "退伍军人节");
    nth(11, 4, 4, "感恩节");
    fixed(12, 25, "圣诞节");
    return dates;
  }

  function normalize(region, year, data) {
    const result = {};
    const add = (date, name) => {
      if (!date.startsWith(year + "-")) return;
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || Object.hasOwn(result, date.slice(5))) throw Error("假期数据格式异常");
      result[date.slice(5)] = name;
    };
    if (region === "CN") {
      if (data.year !== year || !data.papers?.some(p => /^https?:\/\/www\.gov\.cn\//.test(p))) throw Error("公告缺失");
      for (const item of data.days) {
        if (typeof item.isOffDay !== "boolean" || typeof item.name !== "string") throw Error("假期类型无效");
        add(item.date, item.name + (item.isOffDay ? "" : "补班"));
      }
    } else {
      for (const item of data.vcalendar[0].vevent) {
        const d = item.dtstart[0];
        add(d.slice(0,4) + "-" + d.slice(4,6) + "-" + d.slice(6), item.summary);
      }
    }
    validateDates(result, region, year);
    return result;
  }

  function validateDates(dates, region, year) {
    const keys = Object.keys(dates);
    const nationalDay = dates["10-01"] || (region === "HK" && dates["10-02"]);
    if (keys.length < (region === "CN" ? 20 : 17) || keys.length > 70 || !nationalDay ||
        !keys.some(k=>k.startsWith("01-")) || (region === "HK" && !dates["12-25"] && !dates["12-26"])) {
      throw Error("全年数据不完整");
    }
    for (const key of keys) {
      const date = year + "-" + key;
      if (!/^\d\d-\d\d$/.test(key) || iso(new Date(date)) !== date ||
          typeof dates[key] !== "string" || !dates[key].trim() || dates[key].length > 40 ||
          /[<>\x00-\x1f]/.test(dates[key])) throw Error("假期数据格式异常");
    }
  }

  function forYear(year) {
    if (cache.has(year)) return cache.get(year);
    const table = {};
    if (year >= 2021 && year <= 9998) table.US = federal(year);
    if (seed[year]) {
      for (const [region, groups] of Object.entries(seed[year])) {
        table[region] = {};
        for (const [title, days] of Object.entries(groups)) {
          for (const date of days.split(" ")) table[region][date] = title;
        }
      }
    } else if (year > 2027) {
      for (const r of ["CN","HK"]) {
        const key = r + year;
        try {
          const {dates, checked} = JSON.parse(localStorage.getItem("chrono-holidays-" + key));
          if (dates) {
            validateDates(dates,r,year);
            table[r] = dates;
          }
          if (checked <= Date.now()) retry.set(key, checked + (dates ? 7 : 1) * day);
        } catch {}
      }
    }
    if (cache.size >= 12) cache.delete(cache.keys().next().value);
    cache.set(year, table);
    return table;
  }

  // Never send credentials or calendar entries to an external data source.
  async function refresh(year, mask, read) {
    if (year <= 2027 || year > new Date().getFullYear() + 1) return false;
    const table = forYear(year);
    const changes = await Promise.all(["CN","HK"].map(region => {
      const key = region + year;
      if (!(mask & flags[region])) return false;
      if (pending.has(key)) return pending.get(key);
      if (Date.now() < retry.get(key)) return false;
      const job = (async () => {
        const checked = Date.now();
        let changed = false;
        try {
          const data = await read("/api/holiday-feed?region=" + region + "&year=" + year);
          const dates = normalize(region, year, data);
          changed = JSON.stringify(table[region]) !== JSON.stringify(dates);
          table[region] = dates;
          retry.set(key, checked + 7 * day);
        } catch (err) {
          if (err.name === "AbortError") return false;
          retry.set(key, checked + day);
        } finally { pending.delete(key); }
        try { localStorage.setItem("chrono-holidays-" + key, JSON.stringify({checked, dates:table[region]})); } catch {}
        return changed;
      })();
      pending.set(key, job);
      return job;
    }));
    return changes.some(Boolean);
  }

  const selected = mask => Object.keys(regions).filter(r => mask & flags[r]);
  function entries(date, mask) {
    if (!(mask & 7)) return [];
    const table = forYear(Number(date.slice(0,4)));
    const rows = [];
    for (const r of selected(mask)) {
      let name = table[r]?.[date.slice(5)];
      if (typeof name !== "string") continue;
      const work = r === "CN" && name.endsWith("补班");
      const observed = (r === "US" && name.endsWith("补休")) ||
        (r === "HK" && (/^(一月一日|清明节|佛诞|国庆日|重阳节|复活节星期一)翌日$/.test(name) || name === "农历年初四"));
      if ((work && !(mask & flags.work)) || (observed && !(mask & flags.observed))) continue;
      if (r === "HK") {
        name = name.replace("一月一日","元旦");
        if (observed) name += "（补假）";
      }
      rows.push({region:r, name, work, observed});
    }
    return rows;
  }
  function annual(year, mask, month = 0) {
    const table = forYear(year);
    const keys = new Set(selected(mask).flatMap(r => Object.keys(table[r] || {})));
    return [...keys].sort().filter(md => !month || md.startsWith(pad(month) + "-"))
      .map(md => year + "-" + md).map(date => ({date, items:entries(date,mask)})).filter(r => r.items.length);
  }
  return {regions, flags, selected, forYear, normalize, entries, annual, refresh};
})();
