// Every figure shown on the website, with the source it was checked against (see DECISIONS.md → Website figures).
export interface Figure { id: string; label: string; big: string; text: string; source: string; date: string; url: string }

export const FIGURES: Record<string, Figure> = {
  joburg: {
    id: "joburg", label: "Johannesburg road condition", big: "3 in 10 km",
    text: "Of Johannesburg’s more than 13,500 km of roads, 21% were rated poor and 8% very poor in the Johannesburg Roads Agency’s latest visual condition assessment. This is surface condition, not a pothole count.",
    source: "Johannesburg Roads Agency, reported by the Mail & Guardian", date: "11 Sep 2026",
    url: "https://mg.co.za/news/south-africa/2026-09-10-potholes-become-joburg-election-battleground-for-upcoming-polls/",
  },
  cost: {
    id: "cost", label: "Cost of waiting", big: "18×",
    text: "SANRAL said a lack of maintenance increases repair costs by 18 times when a road has to be fully rehabilitated.",
    source: "SANRAL media release, SARF regional conference", date: "18 Oct 2022",
    url: "https://www.nra.co.za/sanral-pages/view/potholes-in-the-spotlight-at-sarf-regional-conference-sanral-stop-over",
  },
  valazonke: {
    id: "valazonke", label: "Reported by the public", big: "120,123",
    text: "Potholes logged through the Vala Zonke app by May 2025. SANRAL said this likely represents only a fraction of the potholes on the roads, because of limited app engagement.",
    source: "SANRAL spokesperson, reported by TimesLIVE", date: "14 May 2025",
    url: "https://www.timeslive.co.za/motoring/features/2025-05-14-the-war-on-potholes-what-you-need-to-know/",
  },
  count: {
    id: "count", label: "Estimated potholes", big: "25 million",
    text: "SANRAL said South Africa had 25 million potholes, up from 15 million five years earlier. No method or survey for this estimate was published with it.",
    source: "SANRAL media release", date: "18 Oct 2022",
    url: "https://www.nra.co.za/sanral-pages/view/potholes-in-the-spotlight-at-sarf-regional-conference-sanral-stop-over",
  },
  backlog: {
    id: "backlog", label: "Maintenance backlog", big: "Over R200 billion",
    text: "The road maintenance backlog was estimated at more than R200 billion when government launched Operation Vala Zonke in 2022. Published backlog figures range widely because they cover different roads; this one is the national estimate given at the launch.",
    source: "Government launch of Vala Zonke, reported by TimesLIVE", date: "14 May 2025",
    url: "https://www.timeslive.co.za/motoring/features/2025-05-14-the-war-on-potholes-what-you-need-to-know/",
  },
  unassigned: {
    id: "unassigned", label: "Reports that could not be routed", big: "42,666",
    text: "Potholes reported on Vala Zonke that SANRAL could not account for, because road authorities had not submitted usable TMH18 road-network data needed to assign each report to the right authority.",
    source: "SANRAL, Operation Vala Zonke presentation (via SABITA)", date: "15 Jul 2024",
    url: "https://www.sabita.co.za/wp-content/uploads/2024/07/sanral_operation-valazonke_15-july-2024.pdf",
  },
};
