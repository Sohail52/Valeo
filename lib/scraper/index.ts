"use server"

import axios from 'axios';
import * as cheerio from 'cheerio';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { extractCurrency, extractDescription, extractPrice } from '../utils';

export async function scrapeAmazonProduct(url: string) {
  if(!url) return;

  try {
    // Route the request through BrightData. The credentials go to the proxy only, never to Amazon.
    const username = process.env.BRIGHT_DATA_USERNAME;
    const password = process.env.BRIGHT_DATA_PASSWORD;
    if (!username || !password) throw new Error('BrightData credentials are not set');

    const session_id = (1000000 * Math.random()) | 0;
    const proxyUrl = new URL('http://brd.superproxy.io:44445');
    proxyUrl.username = `${username}-session-${session_id}`;
    proxyUrl.password = password;

    const httpsAgent = new HttpsProxyAgent(proxyUrl);
    // BrightData can re-sign HTTPS traffic with its own certificate, which Node doesn't trust by default.
    // This must be set on agent.options: as a constructor option it only applies to the proxy connection.
    Object.assign(httpsAgent.options, { rejectUnauthorized: false });

    const options = {
      httpsAgent,
      proxy: false as const,
      timeout: 30000,
    }

    // Fetch the product page
    const response = await axios.get(url, options);
    const $ = cheerio.load(response.data);

    // Extract the product title
    const title = $('#productTitle').text().trim();

    // A CAPTCHA or error page has no title. Don't treat it as a product.
    if (!title) throw new Error(`No product found on the page: ${url}`);

    const currentPrice = extractPrice(
      $('.priceToPay span.a-price-whole').first(),
      $('.a.size.base.a-color-price'),
      $('.a-button-selected .a-color-base'),
    );

    const originalPrice = extractPrice(
      $('#priceblock_ourprice'),
      $('.a-price.a-text-price span.a-offscreen'),
      $('#listPrice'),
      $('#priceblock_dealprice'),
      $('.a-size-base.a-color-price')
    );

    const outOfStock = $('#availability span').text().trim().toLowerCase() === 'currently unavailable';

    const images = 
      $('#imgBlkFront').attr('data-a-dynamic-image') || 
      $('#landingImage').attr('data-a-dynamic-image') ||
      '{}'

    const imageUrls = Object.keys(JSON.parse(images));

    const currency = extractCurrency($('.a-price-symbol'))
    const discountRate = $('.savingsPercentage').text().replace(/[-%]/g, "");

    const description = extractDescription($)

    // Construct data object with scraped information
    const data = {
      url,
      currency: currency || '$',
      image: imageUrls[0],
      title,
      currentPrice: Number(currentPrice) || Number(originalPrice),
      originalPrice: Number(originalPrice) || Number(currentPrice),
      priceHistory: [],
      discountRate: Number(discountRate),
      category: 'category',
      stars: 4.5,
      isOutOfStock: outOfStock,
      description,
      lowestPrice: Number(currentPrice) || Number(originalPrice),
      highestPrice: Number(originalPrice) || Number(currentPrice),
      averagePrice: Number(currentPrice) || Number(originalPrice),
    }

    return data;
  } catch (error: any) {
    // Log only the message: the full error object contains the proxy credentials.
    console.error('Scrape failed:', error.message);
  }
}