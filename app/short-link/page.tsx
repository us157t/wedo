
"use client";

import { useState } from "react";

export default function ShortLinkPage() {
  const [longUrl, setLongUrl] = useState("");
  const [shortUrl, setShortUrl] = useState("");
  const [batchId, setBatchId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  async function handleGenerate() {
    setError("");
    setShortUrl("");
    setBatchId("");
    setCopied(false);

    if (!longUrl.trim()) {
      setError("请输入长链接");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch("/api/short-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          longUrl: longUrl.trim(),
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.message || "生成失败");
      }

      setShortUrl(data.shortUrl);
      setBatchId(data.batchId);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "生成短链失败"
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy() {
    if (!shortUrl) return;

    try {
      await navigator.clipboard.writeText(shortUrl);
      setCopied(true);

      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      setError("复制失败，请手动复制");
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 p-8">
      <div className="mx-auto max-w-2xl">
        <div className="rounded-xl border bg-white p-8 shadow-sm">

          <h1 className="mb-2 text-2xl font-bold">
            长链转短链
          </h1>

          <p className="mb-8 text-sm text-gray-500">
            将推广长链接转换为 adi0.cc 短链接
          </p>

          {/* 长链接输入 */}
          <div className="mb-5">
            <label className="mb-2 block text-sm font-medium">
              长链接
            </label>

            <textarea
              value={longUrl}
              onChange={(e) => setLongUrl(e.target.value)}
              placeholder="请粘贴完整的长链接"
              className="w-full rounded-lg border p-3 text-sm outline-none focus:border-blue-500"
              rows={5}
            />
          </div>

          {/* 错误提示 */}
          {error && (
            <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-600">
              {error}
            </div>
          )}

          {/* 生成按钮 */}
          <button
            onClick={handleGenerate}
            disabled={loading}
            className="w-full rounded-lg bg-blue-600 p-3 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? "生成中..." : "生成短链"}
          </button>

          {/* 结果 */}
          {shortUrl && (
            <div className="mt-6 rounded-lg border border-green-200 bg-green-50 p-4">

              <div className="mb-3 font-medium text-green-700">
                短链生成成功
              </div>

              <div className="flex gap-2">
                <input
                  value={shortUrl}
                  readOnly
                  className="min-w-0 flex-1 rounded-lg border bg-white p-3 text-sm"
                />

                <button
                  onClick={handleCopy}
                  className="rounded-lg bg-green-600 px-4 text-white hover:bg-green-700"
                >
                  {copied ? "已复制" : "复制"}
                </button>
              </div>

              {/* <div className="mt-3 text-xs text-gray-500">
                批次号：{batchId}
              </div> */}

              {copied && (
                <div className="mt-2 text-sm text-green-600">
                  已复制到剪贴板
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}