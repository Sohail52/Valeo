import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";

import { getLowestPrice, getHighestPrice, getAveragePrice, getEmailNotifType } from "@/lib/utils";
import { connectToDB } from "@/lib/mongoose";
import Product from "@/lib/models/product.model";
import { scrapeAmazonProduct } from "@/lib/scraper";
import { generateEmailBody, sendEmail } from "@/lib/nodemailer";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

async function checkProduct(currentProduct: any) {
  const scrapedProduct = await scrapeAmazonProduct(currentProduct.url);

  if (!scrapedProduct) throw new Error("Scrape failed");

  // Out-of-stock pages have no price. Keep the old price and record only the stock change.
  if (!scrapedProduct.currentPrice) {
    if (!scrapedProduct.isOutOfStock) throw new Error("No price found");
    await Product.updateOne({ _id: currentProduct._id }, { isOutOfStock: true });
    return;
  }

  // Zero prices came from failed scrapes in earlier versions.
  currentProduct.priceHistory = currentProduct.priceHistory.filter((item: any) => item.price > 0);

  const updatedPriceHistory = [
    ...currentProduct.priceHistory,
    { price: scrapedProduct.currentPrice },
  ];

  const updatedProduct = await Product.findOneAndUpdate(
    { _id: currentProduct._id },
    {
      ...scrapedProduct,
      priceHistory: updatedPriceHistory,
      lowestPrice: getLowestPrice(updatedPriceHistory),
      highestPrice: getHighestPrice(updatedPriceHistory),
      averagePrice: getAveragePrice(updatedPriceHistory),
    },
    { new: true }
  );

  const emailNotifType = getEmailNotifType(scrapedProduct, currentProduct);

  if (emailNotifType && updatedProduct?.users.length > 0) {
    const emailContent = await generateEmailBody(
      { title: updatedProduct.title, url: updatedProduct.url },
      emailNotifType
    );
    await sendEmail(emailContent, updatedProduct.users.map((user: any) => user.email));
  }
}

export async function GET(request: Request) {
  // Vercel sends CRON_SECRET as a bearer token with each scheduled run.
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  await connectToDB();
  const products = await Product.find({});

  // allSettled: one failed product must not stop the others.
  const results = await Promise.allSettled(products.map(checkProduct));

  let failed = 0;
  results.forEach((result, i) => {
    if (result.status === "rejected") {
      failed++;
      console.error(`Price check failed for ${products[i].url}:`, result.reason?.message);
    }
  });

  revalidatePath("/");

  // Return counts only. Product records contain subscribers' email addresses.
  return NextResponse.json({ message: "Ok", checked: products.length, failed });
}
