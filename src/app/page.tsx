"use client";

import React from "react";
import dynamic from "next/dynamic";
import Navbar from "@/components/Navbar";
import HeroCountdown from "@/components/HeroCountdown";
import HomeJournalSection from "@/components/HomeJournalSection";
import { useSiteData } from "@/context/SiteDataContext";

const BioSection = dynamic(() => import("@/components/BioSection"), { ssr: true });
const AnatomySection = dynamic(() => import("@/components/AnatomySection"), { ssr: true });
const HattrickShowcase = dynamic(() => import("@/components/HattrickShowcase"), { ssr: true });
const OpponentsSection = dynamic(() => import("@/components/OpponentsSection"), { ssr: true });
const TrophyRoomSection = dynamic(() => import("@/components/TrophyRoomSection"), { ssr: true });
const SeasonsChartSection = dynamic(() => import("@/components/SeasonsChartSection"), { ssr: true });
const FinalsAndMilestonesSection = dynamic(
  () => import("@/components/FinalsAndMilestonesSection"),
  { ssr: true }
);
const FanVaultStore = dynamic(() => import("@/components/FanVaultStore"), { ssr: true });
const EditorialStandardsBanner = dynamic(
  () => import("@/components/EditorialStandardsBanner"),
  { ssr: true }
);
const Footer = dynamic(() => import("@/components/Footer"), { ssr: true });

export default function HomePage() {
  const { goals, showFanVault } = useSiteData();

  return (
    <main className="min-h-screen bg-[#08090C] text-[#F8FAFC] selection:bg-[#D4AF37]/30 selection:text-[#FFF7D6]">
      {/* Sticky Navigation Bar */}
      <Navbar />

      {/* Hero Section: The Countdown Chamber */}
      <HeroCountdown currentGoals={goals} />

      {/* Editorial Showcase: Road to 1,000 Analysis & Methodology */}
      <div className="cv-auto">
        <HomeJournalSection />
      </div>

      {/* Chapter 1: Bio & Eras */}
      <div className="cv-auto">
        <BioSection />
      </div>

      {/* Chapter 2: The Scoring Anatomy */}
      <div className="cv-auto">
        <AnatomySection currentGoals={goals} />
      </div>

      {/* Chapter 3: 66 Hattricks & Pokers */}
      <div className="cv-auto">
        <HattrickShowcase />
      </div>

      {/* Chapter 4: Favorite Opponents (Prey List) */}
      <div className="cv-auto">
        <OpponentsSection />
      </div>

      {/* Chapter 5: Trophy Room & World Records */}
      <div className="cv-auto">
        <TrophyRoomSection />
      </div>

      {/* Chapter 6: Seasons Matrix & Discipline */}
      <div className="cv-auto">
        <SeasonsChartSection />
      </div>

      {/* Chapter 7: Finals & 1000 Goals Archive */}
      <div className="cv-auto">
        <FinalsAndMilestonesSection />
      </div>

      {/* Chapter 8: Fan Vault & Memorabilia Store (Controlled via Admin) */}
      {showFanVault && (
        <div className="cv-auto">
          <FanVaultStore />
        </div>
      )}

      {/* Editorial Standards & Verification Banner (Bottom of Homepage) */}
      <div className="cv-auto">
        <EditorialStandardsBanner />
      </div>

      {/* Footer & SEO FAQ */}
      <div className="cv-auto">
        <Footer />
      </div>
    </main>
  );
}
