const {ORDER_STATUS} = require('../constants');
// Single source for every user-facing message (target-backend.md section 13).
// Messages with dynamic parts (OUT_OF_STOCK, INSUFFICIENT_STOCK, PRICE_CHANGED,
// CATEGORY_NOT_EMPTY) hold a generic default. The service passes the specific text.
const defineErrors = (rows) =>
  Object.freeze(
    Object.fromEntries(
      rows.map(([code, status, message]) => [code, Object.freeze({ code, status, message })]),
    ),
  );

const ERRORS = defineErrors([
  ['VALIDATION_ERROR', 400, 'Please check the highlighted fields.'],
  ['UNAUTHENTICATED', 401, 'Please log in to continue.'],
  ['SESSION_EXPIRED', 401, 'Your session has expired. Please log in again.'],
  ['INVALID_CREDENTIALS', 401, 'Incorrect email or password.'],
  ['INVALID_CODE', 400, 'This code is incorrect or has expired. Please request a new one.'],
  ['BAD_REQUEST', 400, "We couldn't read that request. Please try again."],
  ['FORBIDDEN', 403, "You don't have permission to do that."],
  ['ACCOUNT_DISABLED', 403, 'This account has been deactivated. Please contact support.'],
  [
    'EMAIL_NOT_VERIFIED',
    403,
    'Please verify your email to place an order. We can send you a new code.',
  ],
  ['USER_NOT_FOUND', 404, "We couldn't find that user."],
  ['ADDRESS_NOT_FOUND', 404, "We couldn't find that address."],
  ['ADDRESS_EXISTS', 409, "You've already saved this address."],
  [
    'ADDRESS_LIMIT_REACHED',
    409,
    'You can save up to 10 addresses. Please remove one before adding another.',
  ],
  ['PRODUCT_NOT_FOUND', 404, "We couldn't find that product. It may have been removed."],
  ['ORDER_NOT_FOUND', 404, "We couldn't find that order."],
  ['NOT_FOUND', 404, "We couldn't find what you're looking for."],
  ['ROUTE_NOT_FOUND', 404, "That page or action doesn't exist."],
  ['EMAIL_EXISTS', 409, 'An account with this email already exists. Try logging in instead.'],
  ['CONFLICT', 409, 'Already exists. Please use a different value.'],
  ['OUT_OF_STOCK', 409, 'Sorry, that item just sold out.'],
  ['INSUFFICIENT_STOCK', 409, "There isn't enough stock for that quantity."],
  ['CART_HAS_ISSUES', 409, 'Some items in your cart changed. Please review them.'],
  ['CART_FULL', 409, 'Your cart is full. Please remove an item before adding another.'],
  ['WISHLIST_FULL', 409, 'Your wishlist is full. Please remove an item before adding another.'],
  ['PRICE_CHANGED', 409, 'The price of an item in your cart changed.'],
  ['AREA_NOT_DELIVERABLE', 400, "We don't deliver to this area yet."],
  ['CART_EMPTY', 400, 'Your cart is empty. Add something before checking out.'],
  [
    'PAYMENT_INIT_FAILED',
    502,
    "We couldn't start your payment. You haven't been charged. Please try again.",
  ],
  [
    'PAYMENT_FAILED',
    400,
    "Your payment didn't go through. Please try again or use a different card.",
  ],
  [
    'PAYMENT_MISMATCH',
    400,
    "We couldn't confirm this payment. Please contact support with your order number.",
  ],
  ['ORDER_NOT_CANCELLABLE', 409, "This order has already shipped and can't be cancelled."],
  ['ORDER_NOT_PAYABLE', 409, "This order is no longer waiting for payment. Please check your orders or place a new one."],
  [
    'CANCELLATION_ALREADY_REQUESTED',
    409,
    "You've already sent a cancellation request for this order.",
  ],
  ['ORDER_STATUS_INVALID', 409, "This order can't be moved to that status right now."],
  [
    'CANCELLATION_PENDING',
    409,
    'This order has a cancellation request waiting. Approve or reject it first.',
  ],
  ['REFUND_NOT_NEEDED', 409, "This order doesn't have a refund waiting."],
  [
    'CATEGORY_NOT_EMPTY',
    409,
    'This category still has products. Move or deactivate them first.',
  ],
  ['RATE_LIMITED', 429, 'Too many attempts. Please wait a few minutes and try again.'],
  ['SERVER_ERROR', 500, 'Something went wrong on our side. Please try again in a moment.'],
]);

const EMPTY = Object.freeze({
  PRODUCTS: 'No products here yet. Check back soon.',
  PRODUCTS_FILTERED:
    'No products match your filters. Try removing a filter or searching for something else.',
  PRODUCTS_SEARCH: (query) =>
    `No results for “${query}”. Check the spelling or try a different word.`,
  SUB_CATEGORY: "We're restocking this section. Have a look at similar items.",
  CART: 'Your cart is empty.',
  WISHLIST: 'Your wishlist is empty. Tap the heart on items you love to save them.',
  ORDERS: "You haven't placed any orders yet.",
  ADDRESSES: "You haven't saved an address yet.",
  DELIVERY_ZONES: "We're not delivering anywhere yet. Please check back soon.",
  ADMIN_ORDERS: 'No orders match these filters.',
  ADMIN_LOW_STOCK: 'Everything is well stocked.',
  ADMIN_CUSTOMERS: 'No customers match your search.'
});

// Per-field messages for Joi, keyed by Joi's error type.
const VALIDATION_MESSAGES = Object.freeze({
  'any.required': 'This field is required.',
  'any.only': 'Please choose one of the allowed options.',
  'any.invalid': "This value isn't valid.",
  'string.base': 'Enter text for this field.',
  'string.empty': "This field can't be empty.",
  'string.email': 'Enter a valid email address.',
  'string.min': 'This is too short. Use at least {#limit} characters.',
  'string.max': 'This is too long. Use at most {#limit} characters.',
  'string.pattern.base': "This isn't in the right format.",
  'string.uri': 'Enter a valid web address.',
  'string.uriCustomScheme': 'Enter a valid web address starting with https://',
  'number.base': 'Enter a valid number.',
  'number.integer': 'Enter a whole number.',
  'number.min': 'This must be at least {#limit}.',
  'number.max': 'This must be at most {#limit}.',
  'number.greater': 'This must be greater than {#limit}.',
  'boolean.base': 'Choose yes or no.',
  'array.base': "This isn't in the right format.",
  'array.min': 'Add at least {#limit} item(s).',
  'array.max': 'You can add at most {#limit} items.',
  'date.base': 'Enter a valid date.',
  'object.base': "We couldn't read that request. Please try again.",
  'object.min': 'Send at least one field to update.',
  'object.and': 'Send the category and the sub-category together.',
  'objectId.invalid': "That selection isn't valid.",
  'date.format': 'Enter a valid date.',
  'date.min': 'This date must be on or after the start date.',
});

// Money is stored in kobo, people read naira: 150000 kobo -> ₦1,500.
const formatNaira = (kobo) =>
  `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: kobo % 100 ? 2 : 0 })}`;
// "pending_payment" -> "pending payment", for sentences a person reads.
const statusLabel = (status) => status.replace('_', ' ');

const MESSAGES = Object.freeze({
  CODE_FORMAT: 'Enter the 6-digit code from your email.',
  LOGGED_OUT: 'You have been logged out.',
  EMAIL_VERIFIED: 'Your email has been verified. Thank you!',
  VERIFICATION_SENT: "We've sent a new verification code to your email.",
  EMAIL_ALREADY_VERIFIED: 'Your email is already verified.',
  FORGOT_PASSWORD: "If an account exists for this email, we've sent a reset code.",
  PASSWORD_RESET: 'Your password has been reset. Please log in with your new password.',
  PASSWORD_CHANGED: 'Your password has been changed. Please log in again.',
  CURRENT_PASSWORD_INCORRECT: 'Your current password is incorrect.',
  ADDRESS_DELETED: 'Address removed.',
  PASSWORD_LENGTH: 'Password must be between 8 and 72 characters.',
  PHONE_INVALID: 'Enter a valid Nigerian phone number, like 08012345678.',
  STATE_INVALID: 'Choose a valid Nigerian state.',
  LETTERS_ONLY: 'Use letters, spaces, hyphens or apostrophes only.',
  CATEGORY_NAME_INVALID:
    "Use letters, numbers, spaces, & . ' or - only, starting with a letter or number.",
  PARENT_INVALID: 'Choose a main category as the parent.',
  CATEGORY_DEACTIVATED: 'Category deactivated.',
  CATEGORY_HAS_PRODUCTS: (count) =>
    `This category still has ${count} ${count === 1 ? 'product' : 'products'}. Move or deactivate them first.`,
  PRODUCT_DEACTIVATED: 'Product deactivated.',
  PRODUCT_NAME_INVALID: 'The product name needs at least one letter or number.',
  PRODUCT_NAME_TAKEN: 'A product with this name already exists. Please use a different name.',
  SKU_TAKEN: 'One of these SKUs is already used by another product. Each SKU must be unique.',
  SKU_INVALID: 'Use capital letters, numbers, hyphens or underscores only.',
  SIZE_INVALID: 'Use letters, numbers, spaces, dots, slashes or hyphens only.',
  COLOR_INVALID: 'Use letters, spaces or hyphens only.',
  BRAND_INVALID: "Use letters, numbers, spaces, & ' . , + or - only, starting with a letter or number.",
  PRODUCT_CATEGORY_INVALID: 'Choose a main category.',
  PRODUCT_SUBCATEGORY_INVALID: 'Choose a sub-category that belongs to the selected category.',
  COMPARE_PRICE_INVALID: 'The original price must be higher than the selling price.',
  VARIANTS_DUPLICATE:
    'Each SKU, and each size and color combination, can only be used once per product.',
  VARIANT_NOT_FOUND: "We couldn't find that product or variant.",
  ZONE_DEACTIVATED: 'Delivery zone deactivated.',
  ZONE_EXISTS: 'This city is already set up. Its current details are shown.',
  ZONE_CITY_TAKEN: (city) => `${city} is already set up in this state.`,
  CITY_NOT_LISTED: 'Choose a city from the list.',
  ITEM_SOLD_OUT: (label) => `Sorry, ${label} just sold out.`,
  ITEM_LOW_STOCK: (label, count) => `Only ${count} left in stock for ${label}.`,
  CART_MAX_QUANTITY: (max) => `You can buy at most ${max} of one item at a time.`,
  CART_ITEM_NOT_FOUND: "We couldn't find that item in your cart.",
  CART_LOW_STOCK: (label, count) =>
    `We reduced ${label} to ${count} because only ${count} ${count === 1 ? 'is' : 'are'} in stock.`,
  CART_OUT_OF_STOCK: (label) => `${label} is sold out. Remove it or check back soon.`,
  CART_UNAVAILABLE: (label) => `${label} is no longer available. Please remove it from your cart.`,
  ITEM_IN_CART_LIMIT: (label, inCart, stock) =>
    `You already have ${inCart} of ${label} in your cart, and only ${stock} ${stock === 1 ? 'is' : 'are'} in stock.`,
  TOTAL_CHANGED: (expected, actual) =>
    `The total for your order changed from ${formatNaira(expected)} to ${formatNaira(actual)}.`,
  CHECKOUT_USED: 'This checkout was already used. Please check your orders, or start checkout again.',
  ORDER_PLACED: 'Order placed. Waiting for payment.',
  ORDER_EXPIRED: "Your order expired because payment wasn't completed.",
  ORDER_ALREADY_PAID: 'This order has already been paid.',
  ORDER_CANCELLED_BY_CUSTOMER: 'You cancelled this order.',
  PAYMENT_START_FAILED_NOTE: "We couldn't start your payment, so the order was cancelled.",
  PAYMENT_CONFIRMED: 'Payment confirmed.',
  PAYMENT_LATE_RESTOCKED:
    'Payment received after the order expired. Your items were reserved again.',
  PAYMENT_LATE_NO_STOCK:
    'Payment received after the order expired, but the items sold out. We will refund you.',
  IMAGE_URL_INVALID: 'Upload the image through the store uploader and use the address it returns.',
  STATUS_CHANGE_INVALID: (current, target) =>
    `This order is ${statusLabel(current)}, so it can't be marked ${statusLabel(target)}.`,
  ORDER_CHANGED: 'This order just changed. Please refresh and try again.',
  NO_PENDING_CANCELLATION: "This order doesn't have a cancellation request waiting.",
  CANCELLATION_APPROVED: 'Cancellation approved. Your refund is being arranged.',
  CANCELLATION_REJECTED: "We couldn't cancel this order. It is still being prepared.",
  REFUND_RECORDED: 'Refund recorded.',
  ORDER_STATUS_LINE: Object.freeze({
    [ORDER_STATUS.PENDING_PAYMENT]: 'Waiting to receive your payment.',
    [ORDER_STATUS.PROCESSING]: "We've received your payment and are preparing your order.",
    [ORDER_STATUS.SHIPPED]: 'Your order is on its way.',
    [ORDER_STATUS.DELIVERED]: 'Your order has been delivered.',
    [ORDER_STATUS.CANCELLED]: 'This order has been cancelled.',
  }),
  ORDER_CANCEL_BLOCKED: Object.freeze({
    [ORDER_STATUS.PENDING_PAYMENT]: "This order hasn't been paid yet, so you can cancel it directly.",
    [ORDER_STATUS.PROCESSING]:
      'This order has been paid. Please send a cancellation request and our team will review it.',
    [ORDER_STATUS.SHIPPED]: "This order has already shipped and can't be cancelled.",
    [ORDER_STATUS.DELIVERED]: "This order has already been delivered and can't be cancelled.",
    [ORDER_STATUS.CANCELLED]: 'This order has been cancelled.',
  }),
});

module.exports = { ERRORS, EMPTY, VALIDATION_MESSAGES, MESSAGES, formatNaira };