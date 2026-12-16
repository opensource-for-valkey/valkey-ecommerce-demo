# Catalog data attribution

The product names, descriptions, brands, attributes, keywords and images in
`products.json` and `frontend/public/assets/products/abo/` come from the
[Amazon Berkeley Objects](https://registry.opendata.aws/amazon-berkeley-objects/)
dataset.

- Credit for the data and images: **Amazon.com**
- Credit for building the dataset: Matthieu Guillaumin, Thomas Dideriksen,
  Kenan Deng, Himanshu Arora (Amazon.com), Jasmine Collins and Jitendra Malik
  (UC Berkeley)
- License: [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)

## Changes made

`scripts/catalog/build-catalog.mjs` selected 408 English listings across 34
subcategories and changed them as follows:

- Removed "Amazon Brand -" style prefixes from names and brands.
- Joined the bullet points into a description and kept up to 8 keywords as tags.
- Used the 256 px "small" images, at most 2 per product.
- Added synthetic fields that are not in the dataset: IDs, categories, vendors,
  prices (INR), discounts, ratings, inventory, popularity and dates.

Each product keeps its original ABO item ID in `source.itemId`.

`categories.json` and `vendors.json` are original to this project. `brands.json` lists the 12 most common brand names in the sample. The vendor, brand, app and payment badges in `frontend/public/assets/images/catalog/` are plain text drawn by `scripts/catalog/build-catalog.mjs`; they are not the brands' logos.
