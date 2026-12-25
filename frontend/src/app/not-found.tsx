import Link from "next/link";
import { StaticHeader } from "@/components/StaticHeader";

export default function NotFound() {
  return (
    <div className="min-h-screen flex flex-col bg-[#f5f5f5]">
      <StaticHeader />
      <main className="flex-1 flex items-center justify-center p-6">
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center max-w-sm w-full">
          <h1 className="text-xl font-bold text-[#111827]">Page Not Found</h1>
          <p className="text-xs text-gray-500 mt-1.5 mb-5">
            The page you requested does not exist.
          </p>
          <Link
            href="/"
            className="inline-block px-5 py-2.5 rounded-lg bg-[#f84464] hover:bg-[#e03353] text-white text-xs font-semibold"
          >
            Back to Concerts
          </Link>
        </div>
      </main>
    </div>
  );
}
