import React from "react"
import ReactDOM from "react-dom/client"
import App from "./app/App"
import { setupPwa } from "./app/pwa"
import "./index.css"
import "./exams.css"
import "./design-system.css"

setupPwa()

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
