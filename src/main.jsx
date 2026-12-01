import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import App from "./App.jsx";
import { reportError } from "./services/observability.js";
import "./index.css";

window.addEventListener("error", (event) => reportError({ code: "UNCAUGHT_ERROR", message: event?.message }));
window.addEventListener("unhandledrejection", (event) => reportError({ code: event?.reason?.code ?? "UNHANDLED_REJECTION" }));

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { reportError({ code: "RENDER_ERROR", message: error?.message }); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, fontFamily: "DM Sans, sans-serif", color: "#102b46" }}>
        <div style={{ maxWidth: 420, textAlign: "center" }}>
          <h1 style={{ fontSize: 24 }}>Something went wrong</h1>
          <p>Please reload the page. If it keeps happening, contact support.</p>
          <button type="button" onClick={() => window.location.reload()} style={{ minHeight: 44, padding: "0 18px", borderRadius: 8, border: 0, background: "#137f70", color: "#fff", fontWeight: 700 }}>Reload</button>
        </div>
      </main>
    );
  }
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ErrorBoundary>
      <HelmetProvider>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <App />
        </BrowserRouter>
      </HelmetProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
