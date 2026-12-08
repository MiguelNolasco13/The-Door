import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";

// Configuração do aplicativo Web do projeto The Door.
const firebaseConfig = {
  apiKey: "AIzaSyDdVzae6A7wuR4OR-q7wGdU1Hb4aG7E320",
  authDomain: "the-door-2f6ca.firebaseapp.com",
  projectId: "the-door-2f6ca",
  storageBucket: "the-door-2f6ca.firebasestorage.app",
  messagingSenderId: "310864202412",
  appId: "1:310864202412:web:c60db1582d678742526d09"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
