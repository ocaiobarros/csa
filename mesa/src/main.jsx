import React from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "framer-motion";
import App from "./App.jsx";
import "./estilo.css";

createRoot(document.getElementById("raiz")).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
);
