import { useState, useMemo } from "react";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock, Globe } from "lucide-react";

const FEATURED_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Madrid",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Istanbul",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Dhaka",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Hong_Kong",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Pacific/Auckland",
  "Africa/Cairo",
  "Africa/Johannesburg",
];

function getAllGlobalTimezones(): string[] {
  try {
    const intlAny = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    if (typeof intlAny.supportedValuesOf === "function") {
      const supported = intlAny.supportedValuesOf("timeZone");
      const set = new Set<string>([...FEATURED_TIMEZONES, ...supported]);
      return Array.from(set);
    }
  } catch {
    // fallback to featured list
  }
  return FEATURED_TIMEZONES;
}

interface CalendarTimePickerProps {
  value: string; // YYYY-MM-DDTHH:mm
  onChange: (nextVal: string) => void;
  timezone: string;
  onTimezoneChange: (nextTz: string) => void;
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const TIME_SLOTS = [
  "06:00",
  "07:00",
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "14:00",
  "16:00",
  "18:00",
  "20:00",
  "21:00",
];

export function CalendarTimePicker({
  value,
  onChange,
  timezone,
  onTimezoneChange,
}: CalendarTimePickerProps) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [tzSearch, setTzSearch] = useState("");

  const parsedDate = useMemo(() => {
    if (value && /^\d{4}-\d{2}-\d{2}/.test(value)) {
      const [datePart, timePart = "09:00"] = value.split("T");
      const [y, m, d] = datePart.split("-").map(Number);
      return { year: y, month: m - 1, day: d, time: timePart.slice(0, 5) };
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate(), time: "09:00" };
  }, [value]);

  const [viewYear, setViewYear] = useState(parsedDate.year);
  const [viewMonth, setViewMonth] = useState(parsedDate.month);

  const allTimezones = useMemo(() => getAllGlobalTimezones(), []);
  const filteredTimezones = useMemo(() => {
    const q = tzSearch.trim().toLowerCase();
    if (!q) return allTimezones;
    return allTimezones.filter((tz) => tz.toLowerCase().includes(q));
  }, [allTimezones, tzSearch]);

  const firstDayOfMonth = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleString("en-US", {
    month: "long",
    year: "numeric",
  });

  const selectDate = (day: number, timeStr = parsedDate.time) => {
    const yyyy = String(viewYear);
    const mm = String(viewMonth + 1).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    onChange(`${yyyy}-${mm}-${dd}T${timeStr}`);
  };

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const displayLabel = value
    ? `${value.replace("T", " · ")}`
    : "Click to open Calendar & pick date/time";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs relative min-w-0">
      {/* Clickable Visual Calendar Picker */}
      <div className="relative min-w-0">
        <label className="block text-[11px] font-semibold text-stone-600 mb-1">
          Publish Date &amp; Time
        </label>
        <button
          type="button"
          onClick={() => setCalendarOpen((o) => !o)}
          className="w-full px-3 py-2 border border-stone-300 rounded-lg bg-white hover:border-indigo-400 flex items-center justify-between gap-2 text-left cursor-pointer"
        >
          <span className="flex items-center gap-2 truncate text-stone-800 font-medium">
            <CalendarIcon className="w-4 h-4 text-indigo-600 shrink-0" />
            <span className="truncate">{displayLabel}</span>
          </span>
          <span className="text-[10px] font-semibold text-indigo-600 shrink-0">
            {calendarOpen ? "Close" : "Pick Date"}
          </span>
        </button>

        {calendarOpen && (
          <div className="mt-2 p-3.5 rounded-xl bg-white border border-indigo-200 shadow-xl space-y-3 z-40">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={prevMonth}
                className="p-1 rounded-lg hover:bg-stone-100 text-stone-600 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-bold text-stone-900">{monthLabel}</span>
              <button
                type="button"
                onClick={nextMonth}
                className="p-1 rounded-lg hover:bg-stone-100 text-stone-600 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center">
              {WEEKDAYS.map((wd) => (
                <div key={wd} className="text-[10px] font-semibold text-stone-400 py-1">
                  {wd}
                </div>
              ))}
              {Array.from({ length: firstDayOfMonth }).map((_, idx) => (
                <div key={`empty-${idx}`} />
              ))}
              {Array.from({ length: daysInMonth }).map((_, idx) => {
                const dayNum = idx + 1;
                const isSelected =
                  Boolean(value) &&
                  parsedDate.year === viewYear &&
                  parsedDate.month === viewMonth &&
                  parsedDate.day === dayNum;
                return (
                  <button
                    key={dayNum}
                    type="button"
                    onClick={() => selectDate(dayNum)}
                    className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                      isSelected
                        ? "bg-indigo-600 text-white font-bold shadow-xs"
                        : "text-stone-700 hover:bg-indigo-50 hover:text-indigo-700"
                    }`}
                  >
                    {dayNum}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-stone-100 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-600">
                <Clock className="w-3.5 h-3.5 text-indigo-600" />
                <span>Select Time Slot</span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
                {TIME_SLOTS.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => {
                      selectDate(parsedDate.day, slot);
                      setCalendarOpen(false);
                    }}
                    className={`py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
                      parsedDate.time === slot
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-indigo-50"
                    }`}
                  >
                    {slot}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Global Timezone Picker (All IANA Global Timezones) */}
      <div className="space-y-1 min-w-0">
        <label className="block text-[11px] font-semibold text-stone-600 truncate">
          Global Timezone ({allTimezones.length} regions available)
        </label>
        <div className="flex flex-col sm:flex-row gap-2 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Globe className="w-3.5 h-3.5 text-indigo-500 absolute left-2.5 top-2.5 pointer-events-none z-10" />
            <select
              aria-label="Global Timezone"
              value={timezone}
              onChange={(e) => onTimezoneChange(e.target.value)}
              className="w-full min-w-0 max-w-full truncate pl-8 pr-6 py-2 border border-stone-300 rounded-lg bg-white text-stone-800 font-medium text-xs"
            >
              {!filteredTimezones.includes(timezone) && <option value={timezone}>{timezone}</option>}
              {filteredTimezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
          <input
            type="text"
            value={tzSearch}
            onChange={(e) => setTzSearch(e.target.value)}
            placeholder="Filter city/zone..."
            className="w-full sm:w-40 shrink-0 min-w-0 px-2.5 py-2 border border-stone-300 rounded-lg bg-white text-xs"
          />
        </div>
      </div>
    </div>
  );
}
