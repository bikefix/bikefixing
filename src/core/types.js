/**
 * Core Bikefix domain types documented via JSDoc `@typedef` for editor
 * IntelliSense and static inspection without requiring a TypeScript build step.
 */

/**
 * @typedef {'shop' | 'mechanic' | 'receptionist' | 'customer'} BikefixRole
 */

/**
 * @typedef {'Booked' | 'ToDo' | 'AwaitingParts' | 'AwaitingCustomer' | 'Ready' | 'Collected' | 'filed'} JobStatus
 */

/**
 * @typedef {Object} StaffNamesDirectory
 * @property {string[]} mechanic
 * @property {string[]} receptionist
 */

/**
 * @typedef {Object} ShopProfile
 * @property {string} displayName - Device-local active user name
 * @property {string} ownerName - Shared Bike Shop Owner name
 * @property {StaffNamesDirectory} [staffNames] - Synced workshop staff lists
 * @property {Record<string, string>} [roleNames] - Device-local per-role remembered names
 * @property {string} shopName
 * @property {string} shopId
 * @property {string} phone
 * @property {string} email
 * @property {string} openingHours
 * @property {string} geohash
 * @property {number} [lastPublicPublishAt]
 */

/**
 * @typedef {Object} PartRecord
 * @property {string} id
 * @property {string} shopId
 * @property {string} title
 * @property {string} [displayName]
 * @property {string} [category]
 * @property {string} [make]
 * @property {number} itemPrice
 * @property {number} labourPrice
 * @property {boolean} [customerSelectable]
 * @property {string} [jobDescription]
 * @property {string} [image] - Compact max 200x200 Base64 data URL or https URL
 * @property {number} [updatedAt]
 */

/**
 * @typedef {Object} ShopPageRecord
 * @property {string} id
 * @property {string} shopId
 * @property {string} url
 * @property {string} title
 * @property {string} content
 * @property {boolean} [published] - False keeps page private in encrypted backup only
 * @property {number} [Weight]
 * @property {string} [image]
 * @property {string} [image512]
 * @property {string} [imageThumb]
 * @property {number} [updatedAt]
 */

/**
 * @typedef {Object} BikeRecord
 * @property {string} id
 * @property {string} make
 * @property {string} model
 * @property {string} [color]
 * @property {string} [phone]
 * @property {string} [notes]
 * @property {{ name?: string, phone?: string, email?: string }} [customer]
 * @property {Array<{ id?: string, date?: string, title: string, notes?: string }>} [history]
 * @property {number} [updatedAt]
 */

/**
 * @typedef {Object} JobRecord
 * @property {string} id
 * @property {string} name
 * @property {JobStatus} [status]
 * @property {string} [shopId]
 * @property {string} [shopName]
 * @property {string} [bike]
 * @property {Array<{ title?: string, name?: string, price?: number, num?: number, partPrice?: number, labourPrice?: number }>} [services]
 * @property {number} [maxPrice]
 * @property {string} [due]
 * @property {number} [updatedAt]
 */

export {}
