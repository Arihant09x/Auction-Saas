"use client";

import React, { useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { EmailAuthProvider, linkWithCredential } from "firebase/auth";
import { AuthGuard } from "../../components/auth/AuthGuard";
import { useAuthStore } from "../../store/auth.store";
import { getFirebaseAuth } from "../../lib/firebase";
import { uploadImage } from "../actions/cloudinary";
import { Phone, MapPin, Camera, Lock, ChevronDown, ChevronUp, Loader2, CheckCircle2, ArrowRight } from "lucide-react";

function CompleteProfileContent() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const { user, firebaseToken, setUser, isHydrated } = useAuthStore();

    const [mobile, setMobile] = useState("");
    const [city, setCity] = useState("");
    const [profileUrl, setProfileUrl] = useState("");
    const [showPasswordSection, setShowPasswordSection] = useState(false);
    const [password, setPassword] = useState("");
    const [uploadingImage, setUploadingImage] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [errors, setErrors] = useState<{ mobile?: string; city?: string; password?: string }>({});

    const nextParam = searchParams.get("next");
    const destination = nextParam && nextParam.startsWith("/") ? nextParam : "/dashboard/organizer";

    useEffect(() => {
        if (!isHydrated || !user) return;
        if (user.mobile && user.city) {
            router.replace(destination);
            return;
        }
        if (user.mobile && !mobile) {
            setMobile(user.mobile.replace(/^\+91/, ""));
        }
        if (user.city && !city) {
            setCity(user.city);
        }
        if ((user.profileUrl || user.photoURL) && !profileUrl) {
            setProfileUrl(user.profileUrl || user.photoURL || "");
        }
    }, [isHydrated, user, router, destination, mobile, city, profileUrl]);

    const validateForm = (): boolean => {
        const nextErrors: { mobile?: string; city?: string; password?: string } = {};
        const cleanMobile = mobile.replace(/[\s-]/g, "").replace(/^\+91/, "");
        if (!/^[6-9]\d{9}$/.test(cleanMobile)) {
            nextErrors.mobile = "Enter a valid 10-digit Indian mobile number";
        }
        if (city.trim().length < 2) {
            nextErrors.city = "City must be at least 2 characters";
        }
        if (showPasswordSection && password.length > 0 && password.length < 8) {
            nextErrors.password = "Backup password must be at least 8 characters";
        }
        setErrors(nextErrors);
        return Object.keys(nextErrors).length === 0;
    };

    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadingImage(true);
        try {
            const formData = new FormData();
            formData.append("file", file);
            const uploadedUrl = await uploadImage(formData);
            setProfileUrl(uploadedUrl);
            toast.success("Profile photo uploaded!");
        } catch (err: any) {
            toast.error(err?.message || "Failed to upload image");
        } finally {
            setUploadingImage(false);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!validateForm()) return;
        if (!firebaseToken) {
            toast.error("Session expired. Please sign in again.");
            return;
        }

        setSubmitting(true);
        try {
            const cleanMobile = mobile.replace(/[\s-]/g, "").replace(/^\+91/, "");
            const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

            const payload: Record<string, string> = {
                mobile: cleanMobile,
                city: city.trim(),
            };
            if (profileUrl.trim()) {
                payload.profileUrl = profileUrl.trim();
            }
            if (showPasswordSection && password.trim().length >= 8) {
                payload.password = password.trim();
            }

            const res = await fetch(`${apiUrl}/users/me/complete-profile`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${firebaseToken}`,
                },
                body: JSON.stringify(payload),
            });

            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(json?.message || "Failed to update profile");
            }

            const updatedUser = json?.data ?? json;

            // Optional Firebase Email/Password credential linking
            if (payload.password && user?.email) {
                try {
                    const fbAuth = await getFirebaseAuth();
                    if (fbAuth.currentUser) {
                        const cred = EmailAuthProvider.credential(user.email, payload.password);
                        await linkWithCredential(fbAuth.currentUser, cred);
                    }
                } catch (linkErr: any) {
                    if (
                        linkErr?.code !== "auth/provider-already-linked" &&
                        linkErr?.code !== "auth/credential-already-in-use"
                    ) {
                        console.warn("Firebase password link notice:", linkErr?.message);
                    }
                }
            }

            setUser({ ...(user as any), ...updatedUser });
            toast.success("Profile completed! Redirecting to dashboard...");
            router.replace(destination);
        } catch (err: any) {
            toast.error(err?.message || "Could not complete profile");
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="min-h-screen bg-gradient-to-br from-[#011845] via-[#012972] to-[#072460] flex items-center justify-center p-4 font-['Poppins']">
            <div className="w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-white/10 overflow-hidden">
                <div className="bg-[#012972] px-6 py-5 text-white border-b border-white/10">
                    <div className="flex items-center gap-2 text-[#ffba00] text-xs font-bold uppercase tracking-wider mb-1">
                        <CheckCircle2 className="w-4 h-4" /> One Final Step
                    </div>
                    <h1 className="text-xl font-extrabold">Complete Your Organizer Profile</h1>
                    <p className="text-xs text-blue-100/80 mt-1">
                        Add your mobile number and city for payment receipts and auction management.
                    </p>
                </div>

                <form onSubmit={handleSubmit} className="p-6 space-y-5">
                    {/* Profile Picture */}
                    <div className="flex items-center gap-4">
                        <div className="relative w-16 h-16 rounded-full overflow-hidden bg-gray-100 border-2 border-[#012972]/20 shrink-0 flex items-center justify-center">
                            {profileUrl ? (
                                <img src={profileUrl} alt="Profile" className="w-full h-full object-cover" />
                            ) : (
                                <span className="text-lg font-bold text-[#012972]">
                                    {user?.name?.charAt(0)?.toUpperCase() || "U"}
                                </span>
                            )}
                            {uploadingImage && (
                                <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                                    <Loader2 className="w-5 h-5 animate-spin text-white" />
                                </div>
                            )}
                        </div>
                        <div className="flex-1">
                            <p className="text-sm font-bold text-gray-800">{user?.name || "Organizer"}</p>
                            <p className="text-xs text-gray-500 truncate">{user?.email}</p>
                            <label className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#012972] hover:text-[#0d44b5] cursor-pointer">
                                <Camera className="w-3.5 h-3.5" />
                                <span>{uploadingImage ? "Uploading..." : "Change Profile Photo (Optional)"}</span>
                                <input
                                    type="file"
                                    accept="image/*"
                                    onChange={handleImageUpload}
                                    disabled={uploadingImage}
                                    className="hidden"
                                />
                            </label>
                        </div>
                    </div>

                    {/* Mobile Number (Required) */}
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-wider text-gray-700 mb-1.5">
                            Mobile Number <span className="text-red-500">*</span>
                        </label>
                        <div className="flex items-center border border-gray-300 rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-[#012972] focus-within:border-[#012972]">
                            <span className="px-3 py-2.5 bg-gray-100 text-gray-700 text-sm font-bold border-r border-gray-300 flex items-center gap-1">
                                <Phone className="w-3.5 h-3.5 text-[#012972]" /> +91
                            </span>
                            <input
                                type="tel"
                                inputMode="numeric"
                                maxLength={10}
                                value={mobile}
                                onChange={(e) => {
                                    setMobile(e.target.value.replace(/\D/g, "").slice(0, 10));
                                    if (errors.mobile) setErrors((prev) => ({ ...prev, mobile: undefined }));
                                }}
                                placeholder="9876543210"
                                className="w-full px-3 py-2.5 text-sm text-gray-900 outline-none"
                                required
                            />
                        </div>
                        {errors.mobile && <p className="text-xs text-red-600 mt-1">{errors.mobile}</p>}
                    </div>

                    {/* City (Required) */}
                    <div>
                        <label className="block text-xs font-bold uppercase tracking-wider text-gray-700 mb-1.5">
                            Location / City <span className="text-red-500">*</span>
                        </label>
                        <div className="flex items-center border border-gray-300 rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-[#012972] focus-within:border-[#012972]">
                            <span className="pl-3 text-gray-400">
                                <MapPin className="w-4 h-4" />
                            </span>
                            <input
                                type="text"
                                value={city}
                                onChange={(e) => {
                                    setCity(e.target.value);
                                    if (errors.city) setErrors((prev) => ({ ...prev, city: undefined }));
                                }}
                                placeholder="e.g. Mumbai, Bengaluru, Belagavi"
                                className="w-full px-3 py-2.5 text-sm text-gray-900 outline-none"
                                required
                            />
                        </div>
                        {errors.city && <p className="text-xs text-red-600 mt-1">{errors.city}</p>}
                    </div>

                    {/* Optional Backup Password */}
                    <div className="border border-gray-200 rounded-xl overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setShowPasswordSection((v) => !v)}
                            className="w-full px-4 py-3 bg-gray-50 hover:bg-gray-100 flex items-center justify-between text-xs font-bold text-gray-700 cursor-pointer"
                        >
                            <span className="flex items-center gap-2">
                                <Lock className="w-3.5 h-3.5 text-[#012972]" />
                                Set a backup password (optional)
                            </span>
                            {showPasswordSection ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </button>
                        {showPasswordSection && (
                            <div className="p-4 bg-white border-t border-gray-200">
                                <input
                                    type="password"
                                    value={password}
                                    onChange={(e) => {
                                        setPassword(e.target.value);
                                        if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
                                    }}
                                    placeholder="Minimum 8 characters (leave blank to skip)"
                                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg text-sm text-gray-900 outline-none focus:ring-2 focus:ring-[#012972]"
                                />
                                {errors.password && <p className="text-xs text-red-600 mt-1">{errors.password}</p>}
                                <p className="text-[11px] text-gray-500 mt-1.5">
                                    Allows signing in with email &amp; password later in addition to Google Sign-In.
                                </p>
                            </div>
                        )}
                    </div>

                    <button
                        type="submit"
                        disabled={submitting || uploadingImage}
                        className="w-full py-3 rounded-xl bg-[#ffba00] hover:bg-[#e5a800] text-[#012972] font-extrabold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60 shadow-md"
                    >
                        {submitting ? (
                            <>
                                <Loader2 className="w-4 h-4 animate-spin" /> Saving Profile...
                            </>
                        ) : (
                            <>
                                Save &amp; Continue to Dashboard <ArrowRight className="w-4 h-4" />
                            </>
                        )}
                    </button>
                </form>
            </div>
        </div>
    );
}

export default function CompleteProfilePage() {
    return (
        <AuthGuard>
            <Suspense
                fallback={
                    <div className="flex h-screen w-full items-center justify-center bg-[#012972] text-white">
                        <Loader2 className="h-8 w-8 animate-spin text-[#ffba00]" />
                    </div>
                }
            >
                <CompleteProfileContent />
            </Suspense>
        </AuthGuard>
    );
}
