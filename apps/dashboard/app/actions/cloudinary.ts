export async function uploadImage(formData: FormData): Promise<string> {
    const file = formData.get("file");
    if (!file) throw new Error("No file provided");

    const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";
    const response = await fetch(`${apiUrl}/upload/image`, {
        method: "POST",
        body: formData,
    });

    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(json?.message || json?.error || "Failed to upload image");
    }

    const url = json?.data?.url || json?.url;
    if (!url) {
        throw new Error("Invalid upload response from server");
    }
    return url as string;
}
