import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

function formatINR(amount: number | string | undefined | null): string {
    const num = Number(amount) || 0;
    return `Rs. ${num.toLocaleString("en-IN")}`;
}

async function loadImageAsDataUrl(url?: string | null): Promise<string | null> {
    if (!url || typeof window === "undefined") return null;
    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3500);
        const res = await fetch(url, { mode: "cors", signal: controller.signal });
        clearTimeout(timeout);
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string | null>((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
        });
    } catch {
        return null;
    }
}

export async function generateAuctionPdfReport(auctionId: string, firebaseToken: string) {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";
    const res = await fetch(`${apiUrl}/auction/${auctionId}/report`, {
        headers: { Authorization: `Bearer ${firebaseToken}` },
    });

    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || "Failed to fetch auction report data");
    }

    const json = await res.json();
    const report = json?.data ?? json;
    const { auction, analytics, teams = [], players = [] } = report;

    // Preload images in parallel (capped concurrency-friendly via Promise.allSettled)
    const imageMap = new Map<string, string>();
    const urlsToLoad = new Set<string>();
    if (auction?.logo) urlsToLoad.add(auction.logo);
    if (analytics?.mostExpensive?.profilePic) urlsToLoad.add(analytics.mostExpensive.profilePic);
    for (const t of teams) {
        if (t.logo) urlsToLoad.add(t.logo);
    }
    for (const p of players.slice(0, 120)) {
        if (p.profilePic) urlsToLoad.add(p.profilePic);
    }

    await Promise.all(
        Array.from(urlsToLoad).map(async (u) => {
            const dataUrl = await loadImageAsDataUrl(u);
            if (dataUrl) imageMap.set(u, dataUrl);
        }),
    );

    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const margin = 14;

    // ─── HEADER BANNER ──────────────────────────────────────────────────────
    doc.setFillColor(1, 41, 114); // #012972
    doc.rect(0, 0, pageWidth, 40, "F");
    doc.setFillColor(255, 186, 0); // #FFBA00
    doc.rect(0, 40, pageWidth, 2, "F");

    const auctionLogoData = auction?.logo ? imageMap.get(auction.logo) : null;
    let textStartX = margin;
    if (auctionLogoData) {
        try {
            doc.setFillColor(255, 255, 255);
            doc.roundedRect(margin, 7, 26, 26, 4, 4, "F");
            doc.addImage(auctionLogoData, "PNG", margin + 1.5, 8.5, 23, 23);
            textStartX = margin + 32;
        } catch {
            textStartX = margin;
        }
    }

    doc.setTextColor(255, 186, 0);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("AUCTION11 OFFICIAL SUMMARY REPORT", textStartX, 13);

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.text(String(auction?.name || "Auction Report").slice(0, 42), textStartX, 22);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const metaParts = [
        auction?.sportsType || "Sports",
        auction?.location || "Online",
        auction?.auctionDate ? new Date(auction.auctionDate).toLocaleDateString("en-IN") : "",
        `Status: ${auction?.status || "COMPLETED"}`,
    ].filter(Boolean);
    doc.text(metaParts.join("  •  "), textStartX, 30);

    let y = 50;

    // ─── EXECUTIVE ANALYTICS KPI CARDS ──────────────────────────────────────
    doc.setTextColor(1, 41, 114);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("Executive Analytics", margin, y);
    y += 4;

    const kpis = [
        { label: "Total Revenue", value: formatINR(analytics?.totalRevenue) },
        { label: "Players Sold", value: `${analytics?.playersSold || 0} / ${analytics?.totalPlayers || 0}` },
        { label: "Unsold Players", value: String(analytics?.playersUnsold || 0) },
        { label: "Average Sold Price", value: formatINR(analytics?.averagePrice) },
    ];

    const cardW = (pageWidth - margin * 2 - 9) / 4;
    kpis.forEach((kpi, idx) => {
        const x = margin + idx * (cardW + 3);
        doc.setFillColor(244, 247, 254);
        doc.setDrawColor(218, 226, 245);
        doc.roundedRect(x, y, cardW, 20, 3, 3, "FD");

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        doc.text(kpi.label.toUpperCase(), x + 3, y + 7);

        doc.setFont("helvetica", "bold");
        doc.setFontSize(10.5);
        doc.setTextColor(1, 41, 114);
        doc.text(kpi.value, x + 3, y + 15);
    });
    y += 26;

    // ─── HIGHEST BID & MOST AGGRESSIVE TEAM SPOTLIGHTS ──────────────────────
    const halfW = (pageWidth - margin * 2 - 4) / 2;

    // Highest Bid Card
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(255, 186, 0);
    doc.roundedRect(margin, y, halfW, 26, 3, 3, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(180, 120, 0);
    doc.text("HIGHEST BID PLAYER", margin + 4, y + 6);

    const topPlayer = analytics?.mostExpensive;
    const topPlayerImg = topPlayer?.profilePic ? imageMap.get(topPlayer.profilePic) : null;
    let tpTextX = margin + 4;
    if (topPlayerImg) {
        try {
            doc.addImage(topPlayerImg, "PNG", margin + 4, y + 9, 14, 14);
            tpTextX = margin + 21;
        } catch {
            tpTextX = margin + 4;
        }
    }
    doc.setTextColor(17, 24, 39);
    doc.setFontSize(10);
    doc.text(topPlayer ? String(topPlayer.name).slice(0, 24) : "No Sold Players", tpTextX, y + 14);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(75, 85, 99);
    doc.text(
        topPlayer
            ? `${formatINR(topPlayer.soldPrice)} • ${topPlayer.teamName || "N/A"}`
            : "-",
        tpTextX,
        y + 20,
    );

    // Most Aggressive Team Card
    const rightX = margin + halfW + 4;
    doc.setFillColor(240, 249, 255);
    doc.setDrawColor(147, 197, 253);
    doc.roundedRect(rightX, y, halfW, 26, 3, 3, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(3, 105, 161);
    doc.text("MOST ACTIVE BIDDING TEAM", rightX + 4, y + 6);
    doc.setTextColor(17, 24, 39);
    doc.setFontSize(10);
    const aggTeam = analytics?.mostAggressiveTeam;
    doc.text(aggTeam ? String(aggTeam.name).slice(0, 26) : "N/A", rightX + 4, y + 14);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(75, 85, 99);
    doc.text(
        aggTeam ? `${aggTeam.bidsCount} total bids placed` : `Total Bids: ${analytics?.totalBids || 0}`,
        rightX + 4,
        y + 20,
    );

    y += 33;

    // ─── CATEGORY-WISE ANALYTICS ────────────────────────────────────────────
    const categoryRows = (analytics?.categoryAnalytics || []).map((c: any) => [
        c.name,
        String(c.totalPlayers),
        String(c.soldCount),
        String(c.unsoldCount),
        formatINR(c.totalSpend),
        c.highestBuy ? `${c.highestBuy.name} (${formatINR(c.highestBuy.soldPrice)})` : "-",
    ]);

    if (categoryRows.length > 0) {
        doc.setTextColor(1, 41, 114);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text("Category-Wise Breakdown", margin, y);

        autoTable(doc, {
            startY: y + 3,
            margin: { left: margin, right: margin },
            head: [["Category", "Total", "Sold", "Unsold", "Total Spend", "Highest Bid"]],
            body: categoryRows,
            headStyles: { fillColor: [1, 41, 114], textColor: 255, fontSize: 8, fontStyle: "bold" },
            bodyStyles: { fontSize: 8, textColor: [31, 41, 55] },
            alternateRowStyles: { fillColor: [248, 250, 252] },
        });
        y = (doc as any).lastAutoTable.finalY + 10;
    }

    // ─── TEAM STANDINGS & PURSE SUMMARY (WITH LOGOS) ────────────────────────
    doc.setTextColor(1, 41, 114);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    if (y > 240) {
        doc.addPage();
        y = 18;
    }
    doc.text("Teams Summary & Purse Breakdown", margin, y);

    autoTable(doc, {
        startY: y + 3,
        margin: { left: margin, right: margin },
        head: [["Logo", "Team Name", "Players", "Spent", "Remaining", "Top Buy"]],
        body: teams.map((t: any) => [
            "",
            `${t.name}${t.shortName ? ` (${t.shortName})` : ""}`,
            String(t.playersCount || 0),
            formatINR(t.purseSpent),
            formatINR(t.purseRemaining),
            t.highestBuy ? `${t.highestBuy.name} (${formatINR(t.highestBuy.soldPrice)})` : "-",
        ]),
        columnStyles: { 0: { cellWidth: 12, minCellHeight: 11 } },
        headStyles: { fillColor: [1, 41, 114], textColor: 255, fontSize: 8, fontStyle: "bold" },
        bodyStyles: { fontSize: 8, valign: "middle", textColor: [31, 41, 55] },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        didDrawCell: (data) => {
            if (data.section === "body" && data.column.index === 0) {
                const team = teams[data.row.index];
                const imgData = team?.logo ? imageMap.get(team.logo) : null;
                if (imgData) {
                    try {
                        doc.addImage(imgData, "PNG", data.cell.x + 2, data.cell.y + 1.5, 8, 8);
                    } catch {
                        // ignore invalid image
                    }
                }
            }
        },
    });
    y = (doc as any).lastAutoTable.finalY + 10;

    // ─── COMPLETE PLAYERS ROSTER (WITH PLAYER PHOTOS) ───────────────────────
    if (y > 240) {
        doc.addPage();
        y = 18;
    }
    doc.setTextColor(1, 41, 114);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(`Complete Player Roster (${players.length} Players)`, margin, y);

    autoTable(doc, {
        startY: y + 3,
        margin: { left: margin, right: margin },
        head: [["Photo", "Player", "Role", "Category", "Base Price", "Sold Price", "Team", "Status"]],
        body: players.map((p: any) => [
            "",
            p.name,
            String(p.role || "").replace(/_/g, " "),
            p.categoryName || "-",
            formatINR(p.basePrice),
            p.status === "SOLD" ? formatINR(p.soldPrice) : "-",
            p.teamName || "-",
            p.status || "UPCOMING",
        ]),
        columnStyles: { 0: { cellWidth: 11, minCellHeight: 10 } },
        headStyles: { fillColor: [1, 41, 114], textColor: 255, fontSize: 7.5, fontStyle: "bold" },
        bodyStyles: { fontSize: 7.5, valign: "middle", textColor: [31, 41, 55] },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        didDrawCell: (data) => {
            if (data.section === "body" && data.column.index === 0) {
                const player = players[data.row.index];
                const imgData = player?.profilePic ? imageMap.get(player.profilePic) : null;
                if (imgData) {
                    try {
                        doc.addImage(imgData, "PNG", data.cell.x + 1.5, data.cell.y + 1, 8, 8);
                    } catch {
                        // ignore invalid image
                    }
                }
            }
        },
    });

    // ─── PAGE FOOTERS ───────────────────────────────────────────────────────
    const totalPages = doc.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        const pageH = doc.internal.pageSize.getHeight();
        doc.setFontSize(8);
        doc.setTextColor(148, 163, 184);
        doc.text(
            `Generated by Auction11 • ${auction?.name || "Auction"} • Page ${i} of ${totalPages}`,
            pageWidth / 2,
            pageH - 7,
            { align: "center" },
        );
    }

    const safeFileName = `${String(auction?.name || "Auction").replace(/[^a-z0-9]+/gi, "_")}_Report.pdf`;
    doc.save(safeFileName);
}
