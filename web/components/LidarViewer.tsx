"use client";
import type { Lidar, Pothole, Survey } from "@/lib/api";

export default function LidarViewer({ lidar }: { survey: Survey; lidar: Lidar; pothole: Pothole }) {
  return <div className="state"><div className="state-box"><h3>{lidar.filename}</h3></div></div>;
}
