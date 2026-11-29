
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import { getAuth } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import { getDatabase } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

// Your Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyBouk7Vk8zu80O3sbgSTUS63gjXoLAyHy0",
  authDomain: "brew26-60b08.firebaseapp.com",
  databaseURL: "https://brew26-60b08-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "brew26-60b08",
  storageBucket: "brew26-60b08.firebasestorage.app",
  messagingSenderId: "927443887885",
  appId: "1:927443887885:web:41f555e31f4c10bdcc7244",
  measurementId: "G-YKGV1ZPXWK"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize services
export const auth = getAuth(app);
export const database = getDatabase(app);
export default app;
