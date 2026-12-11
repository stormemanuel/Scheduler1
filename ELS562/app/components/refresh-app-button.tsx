"use client";

export default function RefreshAppButton() {
  return <button type="button" className="ghost" title="Reload the app to load current data and updates" onClick={() => window.location.reload()}>Refresh app</button>;
}
