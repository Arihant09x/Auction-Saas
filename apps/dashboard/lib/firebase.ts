import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";

let app: FirebaseApp | undefined;
let auth: Auth | null = null;
let initPromise: Promise<Auth> | null = null;

export async function getFirebaseAuth(): Promise<Auth> {
    if (typeof window === "undefined") {
        throw new Error("Firebase Auth can only be initialized in the browser");
    }

    if (auth) return auth;

    if (!initPromise) {
        initPromise = (async () => {
            const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";
            const res = await fetch(`${apiUrl}/auth/firebase-config`);
            if (!res.ok) {
                throw new Error("Failed to load authentication configuration");
            }
            const json = await res.json();
            const firebaseConfig = json?.data ?? json;
            if (!firebaseConfig?.apiKey) {
                throw new Error("Firebase configuration is missing from backend");
            }
            app = getApps().length ? getApp() : initializeApp(firebaseConfig);
            auth = getAuth(app);
            return auth;
        })().catch((err) => {
            initPromise = null;
            throw err;
        });
    }

    return initPromise;
}

export { auth };
export default app;
